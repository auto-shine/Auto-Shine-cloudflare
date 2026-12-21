// Which price zone each local page falls in, worked out as a straight-line distance
// from the Kenilworth centre point in lib/config.js (Z1 up to 10 miles, Z2 up to 20, Z3 up to 30).
//
// A single number means the whole area is comfortably inside that zone.
// Two numbers, e.g. [1, 2], mean the area sits within about 1.5 miles of a zone boundary,
// so some postcodes fall in the next zone up. The page then shows the lower zone as
// "from" prices and tells the customer the exact price depends on their postcode.
//
// These come from approximate village/town centre points. If a booking for a postcode in
// one of these areas comes out in a different zone, change it here and re-run
// `npm run build:area-prices`.
export const AREA_ZONES = {
  // Zone 1
  kenilworth: [1], 'leek-wootton': [1], ashow: [1], 'hill-wootton': [1], stoneleigh: [1],
  'old-milverton': [1], cubbington: [1], 'leamington-spa': [1], warwick: [1], haseley: [1],
  shrewley: [1], 'balsall-common': [1], 'budbrooke-hampton-on-the-hill': [1], hatton: [1],
  rowington: [1], 'radford-semele': [1], barford: [1], knowle: [1], 'bishops-tachbrook': [1],
  claverdon: [1], 'norton-lindsey': [1], snitterfield: [1], 'bentley-heath': [1], ufton: [1],
  'preston-bagot': [1],
  // Near the Zone 1 / Zone 2 boundary
  harbury: [1, 2], chesterton: [1, 2], 'henley-in-arden': [1, 2], 'ashorne-newbold-pacey': [1, 2],
  'hampton-lucy-charlecote': [1, 2], solihull: [1, 2], southam: [1, 2], wellesbourne: [1, 2],
  gaydon: [1, 2],
  // Zone 2
  'stratford-upon-avon': [2], alcester: [2], redditch: [2],
  // Near the Zone 2 / Zone 3 boundary
  daventry: [2, 3], bromsgrove: [2, 3],
  // Zone 3
  banbury: [3], brackley: [3],
};

// County pages show all three zones instead of a single area.
export const COUNTY_PAGES = ['warwickshire', 'worcestershire'];
