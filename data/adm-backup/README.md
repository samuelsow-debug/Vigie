# Airport diagram fallback data

These compact extracts are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and distributed under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See [the accompanying notice](../../public/adm2/LICENSE.md). They were retrieved through [Dresel Overpass North America](https://ovp.dresel.systems/faq.html). Each fetchedAt is the OSM database timestamp. These are unofficial diagrams.

The build compares these copies with its local cache and refreshes older data. To refresh the fallback set, run `node --import tsx scripts/adm-snapshot.ts`, check the dates, identifiers and geometry of the generated public/adm2 files, and copy only newer, verified airport JSON files here. Run `npm test -- tests/airportSnapshots.test.ts`. Keep index.json and private chart corrections out of this folder.
