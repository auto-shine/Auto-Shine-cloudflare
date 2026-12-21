import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SERVICES } from '../lib/config.js';
import { AREA_ZONES, COUNTY_PAGES } from '../scripts/area-zones.mjs';
import { applyBlock, locationSlugs, START, END } from '../scripts/build-area-prices.mjs';

const dir = new URL('../public/', import.meta.url);
const slugs = locationSlugs(dir);

test('every local page has a zone, and every zone entry has a page', () => {
  assert.equal(slugs.length, 43);
  for (const slug of slugs) assert.ok(COUNTY_PAGES.includes(slug) || AREA_ZONES[slug], `${slug} has no zone in scripts/area-zones.mjs`);
  for (const slug of Object.keys(AREA_ZONES)) assert.ok(slugs.includes(slug), `${slug} is in area-zones.mjs but has no page`);
});

test('area price blocks are up to date with the booking price table', () => {
  for (const slug of slugs) {
    const html = readFileSync(new URL(`${slug}.html`, dir), 'utf8');
    assert.ok(html.includes(START) && html.includes(END), `${slug} has no price block (run npm run build:area-prices)`);
    assert.equal(applyBlock(slug, html), html, `${slug} is out of date (run npm run build:area-prices)`);
  }
});

test('area pages show real starting prices as plain text', () => {
  const html = readFileSync(new URL('kenilworth.html', dir), 'utf8');
  const block = html.slice(html.indexOf(START), html.indexOf(END));
  assert.match(block, new RegExp(`From £${SERVICES.EFD.prices.Z1.S}\\b`));
  assert.match(block, new RegExp(`From £${SERVICES.CC.prices.Z1.L}\\b`));
  assert.match(block, /Zone 1/);
  assert.doesNotMatch(block, /15 miles|£1 per mile|fixed price/i);
});

test('boundary areas say the price depends on the postcode', () => {
  for (const slug of Object.keys(AREA_ZONES).filter((s) => AREA_ZONES[s].length === 2)) {
    const html = readFileSync(new URL(`${slug}.html`, dir), 'utf8');
    assert.match(html, /depends on exactly where your car is/, slug);
  }
});
