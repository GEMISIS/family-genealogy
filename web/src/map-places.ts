/* Where the globe puts a place it has no coordinates for. A file of its own, and pure: the API reads which regions
   have a point of their own (family-time.ts `mapKnows`), and places.ts passes the table on to the pages. */
/** Where a marker sits, [longitude, latitude]. Regions outside the United States (US states use the
    centroid of their outline): approximate middles of exactly the region codes the record uses. A
    region that is not listed is counted in its country's marker. Countries: only those whose outline's
    centroid would mislead (Alaska drags the United States north-west, Siberia drags Russia east, and
    so on); the rest use the centroid. */
export const ANCHOR: Record<string, [lon: number, lat: number]> = {
  'GB/ENG': [-1.5, 52.6], 'GB/SCT': [-4.2, 56.8], 'GB/WLS': [-3.8, 52.3], 'GB/NIR': [-6.7, 54.6],
  'DE/NI': [9.2, 52.8], 'DE/HE': [9.0, 50.6], 'DE/RP': [7.4, 49.9], 'DE/BW': [9.0, 48.6],
  'NL/ZH': [4.5, 52.0], 'CH/VD': [6.6, 46.6], 'IT/88': [9.0, 40.1], 'RU/SAR': [46.0, 51.5],
  US: [-96.5, 38.5], RU: [38.5, 56.0], CA: [-82.0, 49.0], FR: [2.5, 46.6], NO: [9.5, 61.0], BM: [-64.75, 32.3]
};
