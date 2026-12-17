// The field wind assignments are independent of the four default demand airports.
// Only ends listed by the station are eligible. Each single-field site uses its ICAO ID.
const stations: Record<string, Record<string, string[]>> = {
  CYUL: { CYUL: ['06L','06R','24L','24R'] },
  CYYZ: { 'South field': ['06L','06R','24L','24R','33L','33R'], 'North field': ['05','15L','15R','23'] },
  CYYC: { 'South field': ['08','11','26','29','35L','35R'], 'North field': ['17L','17R'] },
  CYVR: { 'South field': ['08R','13','26L','31'], 'RWY 08L': ['08L'], 'RWY 26R': ['26R'] },
  CYHZ: { CYHZ: ['05','14','23','32'] },
  CYYT: { CYYT: ['10','16','28','34'] },
  CYOW: { CYOW: ['04','07','14','22','25','32'] },
  CYWG: { CYWG: ['13','18','31','36'] },
  CYEG: { CYEG: ['02','12','20','30'] },
};
export const aeroStations = (icao:string) => Object.hasOwn(stations,icao) ? Object.keys(stations[icao]) : [];

export const fieldAirports = Object.keys(stations);
export const stationEnds = (id:string,station:string) =>
  aeroStations(id).includes(station) ? stations[id][station] : [];
export const aeroEnds = (id:string) => aeroStations(id).flatMap(name=>stations[id][name]);
