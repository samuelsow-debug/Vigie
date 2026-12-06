// DEMO / TEST FIXTURES — never shown unless "Demonstration data" is switched on (a striped banner is then
// permanently displayed). Raw messages are generated relative to the current time and fed through the same
// parsers as live data. Several bulletins are modelled on real messages captured on 2026-11-30 (ARINC CYEG, CYYZ,
// CYOW; CFPS NOTAM E7504/26 and RSC S0920/26); their times and dates are shifted and they must not be read as real.
import { parseAtis } from '../shared/atis';
import { parseAadc } from '../shared/aadc';
import { parseMetar } from '../shared/metar';
import { extractRsc, parseNotam, resolveNotamSet } from '../shared/notam';
import { parseTaf } from '../shared/taf';
import { parseTrackMessage, type TrackSet } from '../shared/tracks';
import { updateEtaLog, type EtaLog } from '../shared/etaLog';
import type { DemandAirport } from '../shared/aadc';
import type { FeedKey } from './store';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const ddhhmm = (d: Date) => `${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
const hhmm = (d: Date) => `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
const ddhh = (d: Date) => `${pad(d.getUTCDate())}${pad(d.getUTCHours())}`;
const yymmddhhmm = (d: Date) => `${pad(d.getUTCFullYear() % 100)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const h = (base: Date, hours: number) => new Date(base.getTime() + hours * 3600_000);
const topOfHour = (d: Date) => new Date(Math.floor(d.getTime() / 3600_000) * 3600_000);

function scenario(now: Date) {
  const obs = topOfHour(now);
  const issue = new Date(Math.floor(now.getTime() / (3 * 3600_000)) * 3 * 3600_000 - 20 * 60000);
  const v0 = topOfHour(h(issue, 1));
  const tafHdr = (st: string, hours = 30) => `TAF ${st} ${ddhhmm(issue)} ${ddhh(v0)}/${ddhh(h(v0, hours))}`;
  const metar: Record<string, string> = {
    CYUL: `METAR CYUL ${ddhhmm(obs)} 16007KT 15SM FEW030 BKN038 BKN180 07/05 A2988 RMK CF1SC5AC1 SLP122`,
    CYYZ: `SPECI CYYZ ${ddhhmm(h(obs, -0.6))} 12006KT 6SM SHRA BR OVC042 08/05 A2971 RMK SC8 SLP068`,
    CYYC: `METAR CYYC ${ddhhmm(obs)} 33018G29KT 3SM -SN BLSN BKN012 OVC025 M04/M06 A2992 RMK SC6SC2`,
    CYVR: `METAR CYVR ${ddhhmm(obs)} 30005KT 20SM BKN052 OVC073 07/07 A2959 RMK SC7AC1 SLP021`,
    CYYT: `METAR CYYT ${ddhhmm(obs)} 15008KT 1/4SM R16/1000FT/D R11/2200FT/N FG VV002 03/03 A2983 RMK FG8`,
    CYQM: `METAR CYQM ${ddhhmm(h(obs, -2))} 24012KT 15SM SCT040 04/M02 A2990`,
    CYHZ: `METAR CYHZ ${ddhhmm(obs)} 21014G24KT 2SM -RA BR OVC008 06/05 A2968 RMK ST8`,
    CYOW: `METAR CYOW ${ddhhmm(obs)} VRB03KT 15SM FEW030 BKN090 03/M01 A2985`,
    CYWG: `METAR CYWG ${ddhhmm(obs)} 32015G25KT 290V350 15SM FEW035 M08/M14 A3012`,
    CYEG: `METAR CYEG ${ddhhmm(obs)} 26002KT 20SM BKN150 BKN250 M04/M05 A2973`,
    CYLW: `SPECI CYLW ${ddhhmm(h(obs, -0.2))} AUTO 34002KT 9SM -RA SCT050 OVC066 03/02 A2973 RMK SLP086`,
  };
  const taf: Record<string, string> = {
    CYUL: `${tafHdr('CYUL')} 14008KT P6SM FEW030 OVC140 BECMG ${ddhh(h(v0, 3))}/${ddhh(h(v0, 5))} 12012KT TEMPO ${ddhh(h(v0, 5))}/${ddhh(h(v0, 10))} 3SM -RA BR OVC020 FM${ddhh(h(v0, 10))}00 18015G25KT 2SM -RA BR OVC008 PROB30 ${ddhh(h(v0, 12))}/${ddhh(h(v0, 16))} 1/2SM FG VV002 FM${ddhh(h(v0, 18))}00 27015G28KT P6SM SCT030 BKN060 RMK NXT FCST BY ${ddhhmm(h(issue, 3))}`,
    CYYZ: `${tafHdr('CYYZ')} 10007KT P6SM FEW012 OVC080 TEMPO ${ddhh(h(v0, 2))}/${ddhh(h(v0, 8))} 4SM -SHRA BR OVC015 FM${ddhh(h(v0, 8))}00 09012KT 1SM -RA BR OVC004 PROB40 ${ddhh(h(v0, 9))}/${ddhh(h(v0, 13))} 1/2SM FG VV002 FM${ddhh(h(v0, 15))}00 25018G30KT P6SM BKN030 RMK NXT FCST BY ${ddhhmm(h(issue, 3))}`,
    CYYC: `${tafHdr('CYYC', 24)} 33018G28KT 3SM -SN BLSN BKN012 OVC025 TEMPO ${ddhh(v0)}/${ddhh(h(v0, 6))} 1SM SN BLSN OVC008 FM${ddhh(h(v0, 9))}00 34012KT P6SM -SN BKN030 BECMG ${ddhh(h(v0, 14))}/${ddhh(h(v0, 16))} 32008KT SCT040 RMK NXT FCST BY ${ddhhmm(h(issue, 3))}`,
    CYVR: `${tafHdr('CYVR')} 31006KT P6SM SCT030 OVC060 FM${ddhh(h(v0, 6))}00 12010KT 5SM -RA BR BKN015 OVC040 TEMPO ${ddhh(h(v0, 8))}/${ddhh(h(v0, 14))} 2SM RA BR OVC008 PROB30 ${ddhh(h(v0, 14))}/${ddhh(h(v0, 18))} -TSRA BKN020CB RMK NXT FCST BY ${ddhhmm(h(issue, 3))}`,
    CYYT: `${tafHdr('CYYT', 24)} 15008KT 1/4SM FG VV002 BECMG ${ddhh(h(v0, 6))}/${ddhh(h(v0, 8))} 22015KT 3SM BR OVC006 FM${ddhh(h(v0, 14))}00 27020G32KT P6SM SCT025 RMK NXT FCST BY ${ddhhmm(h(issue, 3))}`,
  };
  const atis: Record<string, string> = {
    CYUL: `CYUL ARR ATIS K\n${hhmm(obs)} 16007KT 15SM FEW030\nBKN038 07/05 A2988\nAPCH ILS RWY 06L OR 06R.\nLDG RWY 06L AND 06R.\nDEP RWY 06L. RSC 06L\n6/6/6 DRY, DRY, DRY.\nINFORM MONTREAL ATC\nINFO K`,
    CYYZ: `CYYZ ARR ATIS Z\n${hhmm(h(obs, -0.6))} 12005KT 6SM -RA BR\nAPCH PRI ILS RWY 06R,\nAND SRY ILS RWY 05,\nSIMUL PRLL APCH IN EFCT.\nLDG RWY 06R AND 05 DEP RWY 05.\nHIGH INTST RWY OPS INPR, ALL ARRG AND\nDEPARTING ACFT SHUD PLAN MNM RWY OCCUPANCY TIME.`,
    CYYC: `CYYC ARR ATIS P\n${hhmm(obs)} 33018G29KT 3SM -SN\nBLSN BKN012 OVC025\nAPCH ILS RWY 35L AND 35R.\nLDG RWY 35L AND 35R.\nINFORM CALGARY ATC INFO P`,
    CYVR: `CYVR ARR ATIS C\n${hhmm(obs)} 30005KT 20SM BKN052\nAPCH ILS RWY 26L OR 26R.\nLDG AND DEP RWY 26L AND\n26R. INFO C`,
    CYYT: `CYYT ATIS INFO F\n${hhmm(obs)} 15008KT 1/4SM FG VV002.\nCAT II OPS IN PROGRESS RWY 16.\nLDG AND DEP RWY 16.\nINFORM ST JOHNS ATC INFO F`,
    CYQM: `CYQM ATIS INFO D\n${hhmm(h(obs, -2.2))} 24012KT 15SM SCT040.\nLDG AND DEP RWY 24.\nINFO D`,
    CYHZ: `CYHZ ARR ATIS M\n${hhmm(obs)} 21014G24KT 2SM -RA BR OVC008.\nAPCH ILS RWY 23.\nLDG RWY 23. DEP RWY 23.\nINFO M`,
    CYOW: `CYOW ARR ATIS V\n${hhmm(obs)}\nAPCH RNAV Z OR Y OR ILS RWY 07, INFORM ARRL OF REQ APCH ON INITIAL CTC.\nLDG AND DEP RWY 07.`,
    CYWG: `CYWG ATIS INFO S\n${hhmm(obs)} 32015G25KT 290V350.\nLDG AND DEP RWY 36.\nINFO S`,
    CYEG: `CYEG ARR ATIS B\n${hhmm(obs)} 26002KT 20SM CIG\nBKN150 BKN250 M04/M05\nA2973 APCH RNAV Z OR Y\nRWYS 02 AND 30. LDG AND\nDEP RWY 02 AND 30. SIMUL\nAPPROACHES MAY BE IN\nEFCT. . INFORM CYEG ATC\nINFO B`,
  };
  // NOTAMs (relative dates)
  const d0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = (n: number, hh: number, mm = 0) => new Date(d0.getTime() + n * 86400_000 + hh * 3600_000 + mm * 60000);
  const md = (d: Date) => `${MON[d.getUTCMonth()]} ${pad(d.getUTCDate())}`;
  const notams: Array<[string, string]> = [
    ['CYUL', `(E7504/26 NOTAMN\nQ) CZUL/QMRLC/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(day(0, 5))} C) ${yymmddhhmm(day(3, 11))}\nD) ${md(day(0, 0))} ${md(day(1, 0))} ${md(day(3, 0))} 0500-1100\nE) RWY 06R/24L CLSD.\n\nFR:\nRWY 06R/24L CLSD.)`],
    ['CYUL', `(S0920/26 NOTAMR S0873/26\nQ) CZUL/QFAXX/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(h(now, -3))} C) ${yymmddhhmm(h(now, 5))}\nE) RSC 06L 6/6/6 DRY, DRY, DRY. VALID ${md(h(now, -3))} ${hhmm(h(now, -3)).slice(0, 4)} - ${md(h(now, 5))} ${hhmm(h(now, 5)).slice(0, 4)}.\nRSC 24R 6/6/6 DRY, DRY, DRY.\nRSC 06R 6/6/6 DRY, DRY, DRY.\nRSC 24L 6/6/6 DRY, DRY, DRY.\n\nFR:\nRSC 06L 6/6/6 SECHE, SECHE, SECHE.)`],
    ['CYUL', `(E7499/26 NOTAMN\nQ) CZUL/QMXLC/IV/M/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(day(0, 3))} C) ${yymmddhhmm(day(2, 10))}\nD) DLY 0300-1000\nE) TWY B BTN TWY A AND TWY C CLSD.\n\nFR:\nTWY B ENTRE TWY A ET TWY C FERME.)`],
    ['CYUL', `(E7511/26 NOTAMN\nQ) CZUL/QPIAU/I/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(day(1, 2))} C) ${yymmddhhmm(day(1, 9))}\nE) ILS CAT II AND III APCH RWY 24R NOT AUTH DUE TO MAINT.\n\nFR:\nAPCH ILS CAT II ET III RWY 24R NON AUTORISEES EN RAISON DE MAINT.)`],
    ['CYUL', `(E7512/26 NOTAMN\nQ) CZUL/QFTAS/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(h(now, -2))} C) ${yymmddhhmm(h(now, 30))}\nE) RVR 24R NOT AVBL.\n\nFR:\nRVR 24R NON DISPONIBLE.)`],
    ['CYUL', `(E7441/26 NOTAMR E5618/26\nQ) CZUL/QFALT/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${yymmddhhmm(day(-3, 14, 33))} C) ${yymmddhhmm(day(88, 10))}\nE) AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN 213FT\n\nFR:\nAD NON AVBL POUR ACFT ENVERGURE PLUS GRANDE QUE 213FT)`],
    ['CYUL', `(Q1201/26 NOTAMN\nQ) CZUL/QMRLC/IV/NBO/A/000/999/4648N07123W005\nA) CYQB B) ${yymmddhhmm(day(0, 6))} C) ${yymmddhhmm(day(0, 12))}\nE) RWY 06/24 CLSD.\n\nFR:\nRWY 06/24 FERMEE.)`],
    ['CYYZ', `(A5120/26 NOTAMN\nQ) CZYZ/QICAS/I/NBO/A/000/999/4341N07938W005\nA) CYYZ B) ${yymmddhhmm(h(now, -5))} C) ${yymmddhhmm(h(now, 20))}EST\nE) ILS RWY 23 U/S.\n\nFR:\nILS RWY 23 U/S.)`],
    ['CYYZ', `(A5133/26 NOTAMN\nQ) CZYZ/QMRLC/IV/NBO/A/000/999/4341N07938W005\nA) CYYZ B) ${yymmddhhmm(day(1, 4))} C) ${yymmddhhmm(day(1, 10, 30))}\nE) RWY 15L/33R CLSD.\n\nFR:\nRWY 15L/33R FERMEE.)`],
    ['CYVR', `(V2210/26 NOTAMN\nQ) CZVR/QMRLC/IV/NBO/A/000/999/4911N12311W005\nA) CYVR B) ${yymmddhhmm(day(0, 23))} C) ${yymmddhhmm(day(2, 13))}\nD) DLY 2300-1300\nE) RWY 08L/26R CLSD.\n\nFR:\nRWY 08L/26R FERMEE.)`],
    ['CYYZ', `(A5177/26 NOTAMN\nQ) CZYZ/QPAAU/I/NBO/A/000/999/4341N07938W005\nA) CYYZ B) ${yymmddhhmm(h(now, -3))} C) ${yymmddhhmm(day(3, 23, 59))}\nE) STAR TESTO TWO ARR: NON GNSS EQUIPPED ACFT: NOT AUTH DUE MAINT.\n\nFR:\nSTAR TESTO TWO ARR : ACFT NON EQUIPES GNSS : NON AUTORISES EN RAISON DE MAINT.)`],
    ['CYYZ', `(A5150/26 NOTAMN\nQ) CZYZ/QPICH/I/NBO/A/000/999/4341N07938W005\nA) CYYZ B) ${yymmddhhmm(h(now, -20))} C) ${yymmddhhmm(day(2, 20))}EST\nE) RNAV (GNSS) Z RWY 15R APCH: LNAV/VNAV MINIMA NOT AUTH. LNAV MINIMA TO READ: 1000 (431) 1 3/4.\n\nFR:\nRNAV (GNSS) Z RWY 15R APCH: MINIMUMS LNAV/VNAV NON AUTORISES.)`],
    ['CYYZ', `(A5161/26 NOTAMN\nQ) CZYZ/QMXLC/IV/M/A/000/999/4341N07938W005\nA) CYYZ B) ${yymmddhhmm(h(now, -30))} C) ${yymmddhhmm(day(6, 23, 59))}\nE) TWY TC NOT AUTH TO ACFT WITH WINGSPAN GREATER THAN 118FT.\n\nFR:\nTWY TC NON AUTORISEE AUX ACFT ENVERGURE PLUS DE 118FT.)`],
    ['CYHZ', `(H3150/26 NOTAMN\nQ) CZQM/QOBCE/IV/M/A/000/999/4453N06331W005\nA) CYHZ B) ${yymmddhhmm(h(now, -50))} C) ${yymmddhhmm(day(9, 23))}\nE) MOBILE CRANE WITHIN RADIUS 66FT CENTRE 445314N 0633052W APRX 2000FT BEYOND THR RWY 14 AND 1490FT SW RCL. 112FT AGL 555FT AMSL. LGTD, NOT PAINTED.\n\nFR:\nGRUE MOBILE DANS UN RAYON DE 66FT.)`],
    ['CYHZ', `(H3155/26 NOTAMN\nQ) CZQM/QNVAS/IV/BO/A/000/999/4453N06331W005\nA) CYHZ B) ${yymmddhhmm(h(now, -6))} C) ${yymmddhhmm(day(4, 12))}\nE) HALIFAX TML FREQ 363.8MHZ U/S.\n\nFR:\nFREQ TML HALIFAX 363.8MHZ U/S.)`],
    ['CYYC', `(C4410/26 NOTAMN\nQ) CZEG/QMRLT/IV/NBO/A/000/999/5107N11401W005\nA) CYYC B) ${yymmddhhmm(h(now, -30))} C) PERM\nE) RWY 11/29 CLSD TO ACFT WITH WINGSPAN MORE THAN 118FT.\n\nFR:\nRWY 11/29 FERMEE AUX ACFT ENVERGURE PLUS DE 118FT.)`],
    ['CYHZ', `(H3101/26 NOTAMN\nQ) CZQM/QLRAS/IV/NBO/A/000/999/4453N06331W005\nA) CYHZ B) ${yymmddhhmm(h(now, -2))} C) ${yymmddhhmm(h(now, 30))}\nD) SR-SS\nE) RWY 14/32 EDGE LGT U/S.\n\nFR:\nFEUX BORD RWY 14/32 U/S.)`],
    ['CYUL', `(H6790/26 NOTAMR H4551/26\nQ) CZXX/QOECH/IV/NBO/E/000/999/5440N06941W999\nA) CZUL CZQM CZQX B) ${yymmddhhmm(day(-45, 18, 52))} C) ${yymmddhhmm(day(40, 18))}EST\nE) DEMO FIR-WIDE ENTRY RESTRICTION NOTICE (FIXTURE TEXT).\n\nFR:\nAVIS DE DEMONSTRATION (TEXTE FICTIF).)`],
  ];
  return { now, metar, taf, atis, notams };
}

const CITY = (icao: string, now: Date, lang: 'en' | 'fr') => {
  const fr = lang === 'fr';
  const names: Record<string, string> = { CYUL: 'Montréal', CYYZ: 'Toronto', CYYC: 'Calgary', CYVR: 'Vancouver' };
  const base: Record<string, { hi: number[]; lo: number[]; cond: string[]; pop: number[]; wind: number[] }> = {
    CYUL: { hi: [8, 3, -2, -4], lo: [4, -3, -8, -9], cond: ['RA', 'SN', 'CLR', 'FLR'], pop: [90, 60, 10, 30], wind: [30, 40, 20, 15] },
    CYYZ: { hi: [9, 4, 0, -1], lo: [6, -1, -5, -6], cond: ['RA', 'FG', 'CLR', 'SN'], pop: [80, 40, 10, 60], wind: [25, 45, 15, 20] },
    CYYC: { hi: [-2, -6, 1, 5], lo: [-9, -14, -8, -3], cond: ['SN', 'SN', 'CLR', 'CLR'], pop: [80, 70, 10, 0], wind: [40, 30, 15, 50] },
    CYVR: { hi: [8, 9, 7, 8], lo: [6, 6, 4, 5], cond: ['RA', 'TS', 'RA', 'CLR'], pop: [70, 80, 60, 20], wind: [20, 40, 30, 15] },
  };
  const b = base[icao];
  const text = (c: string) => ({
    RA: fr ? 'Pluie. Hauteur de 10 à 15 mm.' : 'Rain. Amount 10 to 15 mm.',
    SN: fr ? 'Neige. Accumulation de 5 cm.' : 'Snow. Amount 5 cm.',
    CLR: fr ? 'Dégagé.' : 'Clear.',
    FG: fr ? 'Brouillard en matinée.' : 'Fog patches in the morning.',
    TS: fr ? 'Averses de pluie. Risque d’orage.' : 'Showers. Risk of a thunderstorm.',
    FLR: fr ? 'Averses de neige passagères.' : 'Flurries.',
  }[c]!);
  const periods = [];
  for (let d = 0; d < 5; d++) {
    const k = Math.min(d, 3);
    const label = (n: number, night: boolean) => {
      const dt = new Date(now.getTime() + n * 86400_000);
      const wd = dt.toLocaleDateString(fr ? 'fr-CA' : 'en-CA', { weekday: 'long' });
      return night ? `${wd} ${fr ? 'soir et nuit' : 'night'}` : wd;
    };
    periods.push({ name: label(d, false), label: d === 0 ? (fr ? "Aujourd'hui" : 'Today') : label(d, false), summary: `${text(b.cond[k])} ${fr ? 'Vents' : 'Wind'} ${b.wind[k]} km/h. ${fr ? 'Maximum' : 'High'} ${b.hi[k]}.`, abbr: b.cond[k], pop: b.pop[k], tempClass: 'high', temp: b.hi[k], windText: null, winds: [{ speed: b.wind[k], gust: b.wind[k] > 30 ? b.wind[k] + 20 : null, dir: 'W', bearing: 27, rank: 'major' }], precipText: null, precipTypes: b.cond[k] === 'RA' || b.cond[k] === 'TS' ? ['rain'] : b.cond[k] === 'SN' || b.cond[k] === 'FLR' ? ['snow'] : [], accum: [] });
    periods.push({ name: label(d, true), label: label(d, true), summary: `${text(b.cond[k])} ${fr ? 'Minimum' : 'Low'} ${b.lo[k]}.`, abbr: b.cond[k], pop: b.pop[k], tempClass: 'low', temp: b.lo[k], windText: null, winds: [{ speed: Math.round(b.wind[k] * 0.7), gust: null, dir: 'W', bearing: 27, rank: 'major' }], precipText: null, precipTypes: [], accum: [] });
  }
  const hourly = Array.from({ length: 24 }, (_, i) => {
    const t = new Date(topOfHour(now).getTime() + (i + 1) * 3600_000);
    const wet = b.cond[0] !== 'CLR' && i >= 3 && i <= 14;
    return { t: t.toISOString(), cond: wet ? (b.cond[0] === 'SN' ? 'Snow' : 'Rain') : 'Cloudy', temp: b.lo[0] + Math.round((b.hi[0] - b.lo[0]) * Math.sin((i / 24) * Math.PI)), lop: wet ? 90 : 20, lopCat: wet ? 'High' : 'Low', windSpd: b.wind[0] + (i > 12 ? 15 : 0), windDir: i > 12 ? 'W' : 'E', gust: i > 12 ? b.wind[0] + 25 : null };
  });
  return { city: names[icao], code: 'fixture', lang, url: 'fixture', issued: h(now, -1).toISOString(), fetchedAt: now.toISOString(), stale: false, periods, hourly, warnings: icao === 'CYYC' ? [{ type: 'warning', priority: 'yellow', description: fr ? 'Avertissement de neige (DÉMO)' : 'Snowfall warning (DEMO)' }] : [] };
};

/** Same shapes as the live API responses, built from the fixture scenario. */
export async function demoFeed(key: FeedKey, args: unknown): Promise<unknown> {
  await new Promise(r => setTimeout(r, 150));
  const now = new Date();
  const s = scenario(now);
  const ids: string[] = (args as { ids?: string[] })?.ids ?? Object.keys(s.metar);
  const src = [{ source: 'fixture', ok: true, fetchedAt: now.toISOString(), note: 'demonstration data' }];
  if (key === 'wx' || key === 'outlook') {
    const stations: Record<string, unknown> = {};
    for (const id of ids) {
      const m = s.metar[id] ? parseMetar(s.metar[id], now) : null;
      const t = s.taf[id] ? parseTaf(s.taf[id], now) : null;
      stations[id] = { metar: m, metarSource: m ? 'fixture' : null, recent: m ? [{ raw: m.raw, time: m.time, source: 'fixture' }] : [], taf: t, tafSource: t ? 'fixture' : null, alternates: [], errors: [...(m ? [] : ['no METAR in fixtures']), ...(t ? [] : ['no TAF in fixtures'])] };
    }
    if (key === 'wx') return { generatedAt: now.toISOString(), stations, sources: src, fixture: true };
    const city: Record<string, unknown> = {};
    for (const id of ids) city[id] = { en: CITY(id, now, 'en'), fr: CITY(id, now, 'fr'), errors: [] };
    return { generatedAt: now.toISOString(), wx: stations, city, sources: src, fixture: true };
  }
  if (key === 'atis') {
    const stations: Record<string, unknown> = {};
    for (const id of ids) {
      const raw = s.atis[id];
      stations[id] = { bulletins: raw ? [parseAtis(raw, { station: id, source: 'fixture', retrievedAt: now.toISOString(), ref: now })] : [], errors: {}, notes: raw ? {} : { fixture: 'no ATIS in fixtures' } };
    }
    return { generatedAt: now.toISOString(), stations, sources: [{ source: 'fixture', configured: true, requested: true }], fixture: true };
  }
  if (key === 'notam') {
    const list = s.notams.filter(([ap]) => ids.includes(ap)).map(([ap, raw]) => parseNotam(raw, { queriedFor: ap, source: 'fixture', issued: now.toISOString() })!).filter(Boolean);
    const r = resolveNotamSet(list, now);
    const rsc: Record<string, unknown> = {};
    for (const n of r.active) { const x = extractRsc(n); if (x.length) rsc[n.queriedFor] = x; }
    return { generatedAt: now.toISOString(), notams: r.active, removed: { expired: r.expired, cancelled: r.cancelled, replaced: r.replaced }, rsc, perSite: Object.fromEntries(ids.map(i => [i, { ok: true, fetchedAt: now.toISOString(), note: 'fixture' }])), parseErrors: [], fixture: true };
  }
  if (key === 'demand') {
    const airports: Record<string, unknown> = {};
    for (const id of ids) {
      if (!DEMO_AAR[id]) { airports[id] = { ok: false, covered: false, error: 'not covered by the FAA AADC' }; continue; }
      airports[id] = { ok: true, covered: true, fetchedAt: now.toISOString(), stale: false, data: parseAadc(demoAadc(id, now), now) };
    }
    return { generatedAt: now.toISOString(), airports, coverage: Object.keys(DEMO_AAR), source: 'demonstration data', fixture: true };
  }
  return { version: 'demo', now: now.toISOString(), auth: false, atis: {}, warnings: [], fixture: true };
}

// ---------------------------------------------------------------- synthetic AADC (same raw shape as fly.faa.gov/aadc/api/airports/{ID})
const DEMO_AAR: Record<string, number> = { CYYZ: 48, CYUL: 36, CYVR: 40, CYYC: 34, CYEG: 24, CYOW: 24, CYHZ: 20, CYLW: 14, CYQB: 14, CYTZ: 12, CYHU: 10 };
const DEMO_FIX: Record<string, string[]> = { CYYZ: ['BOXUM', 'LINNG', 'NUBER', 'RAGID', 'IMEBA'], CYUL: ['BOMBI', 'ESROT', 'LETAK', 'MOLUX'], CYVR: ['CANUC', 'BOOTH', 'JAWZZ'], CYYC: ['OTTRR', 'BIRTE', 'RUBMI'] };
const ORIGINS = ['KORD', 'KEWR', 'KLGA', 'KBOS', 'KATL', 'KDFW', 'CYOW', 'CYUL', 'CYYZ', 'CYVR', 'CYYC', 'CYHZ', 'CYWG', 'EGLL', 'LFPG', 'KLAX', 'KSFO', 'KMIA'];
/** departure centre per demo origin (Canadian ACC / US ARTCC), as AADC reports it */
const DEMO_CENTER: Record<string, string> = {
  CYYZ: 'CZY', CYOW: 'CZU', CYUL: 'CZU', CYQB: 'CZU', CYHZ: 'CZM', CYQM: 'CZM', CYYT: 'CZQ', CYWG: 'CZW', CYYC: 'CZE', CYEG: 'CZE', CYVR: 'CZV', CYLW: 'CZV',
  KJFK: 'ZNY', KLGA: 'ZNY', KEWR: 'ZNY', KBOS: 'ZBW', KORD: 'ZAU', KDTW: 'ZOB', KCLE: 'ZOB', KIAD: 'ZDC', KATL: 'ZTL', KMSP: 'ZMP', KDFW: 'ZFW', KDEN: 'ZDV', KLAX: 'ZLA', KSFO: 'ZOA', KSEA: 'ZSE', KMIA: 'ZMA', KMCO: 'ZJX', KPHL: 'ZNY', KCLT: 'ZTL',
};
function demoAadc(id: string, now: Date) {
  let seed = [...id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const aar = DEMO_AAR[id];
  const h0 = Math.floor(now.getTime() / 3600_000) * 3600_000 - 3600_000;
  const fixes = DEMO_FIX[id] ?? ['NORTH', 'SOUTH', 'EAST', 'WEST'];
  const rates = Array.from({ length: 16 }, (_, i) => String(id === 'CYYZ' && (i === 3 || i === 4) ? 40 : id === 'CYYC' && i >= 2 && i <= 4 ? 28 : aar));
  const timeBuckets = [];
  for (let i = 0; i < 64; i++) {
    const t = h0 + i * 900_000;
    const hourIdx = Math.floor(i / 4);
    // a morning-style bank in hours 3–5 so some hours exceed the rate
    const wave = 0.55 + 0.5 * Math.exp(-(((hourIdx - 4) / 1.6) ** 2)) + 0.25 * Math.exp(-(((hourIdx - 11) / 2) ** 2));
    const n = Math.max(0, Math.round((aar / 4) * wave * (0.8 + rnd() * 0.45)));
    const mins = (t - now.getTime()) / 60_000;
    const st: Record<string, number> = { 'Past Dept Time': 0, Departing: 0, 'EDCT Issued': 0, Irregular: 0, 'Flight Active': 0, Arrived: 0 };
    const fixCounts: Record<string, number> = Object.fromEntries([...fixes, 'OTHER'].map(f => [f, 0]));
    const flights = [];
    const dd = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
    for (let k = 0; k < n; k++) {
      let name: string;
      if (mins < -10) name = 'Arrived';
      else if (mins < 75) { const r = rnd(); name = r < 0.9 - Math.max(0, mins) / 120 ? 'Flight Active' : r < 0.97 ? 'Departing' : 'Past Dept Time'; }
      else { const r = rnd(); name = r < 0.82 ? 'Departing' : r < 0.9 ? 'Flight Active' : id === 'CYYZ' && hourIdx >= 3 && hourIdx <= 4 && r < 0.97 ? 'EDCT Issued' : r < 0.99 ? 'Past Dept Time' : 'Irregular'; }
      st[name]++;
      const f = fixes[Math.floor(rnd() * fixes.length)];
      fixCounts[f]++;
      const origin = ORIGINS[Math.floor(rnd() * ORIGINS.length)];
      const eta = new Date(t + Math.floor(rnd() * 15) * 60_000);
      const block = (60 + Math.floor(rnd() * 180)) * 60_000;
      // keep the departure time consistent with the status: airborne/arrived departed in the past, the rest later
      const etd = new Date(name === 'Arrived' || name === 'Flight Active' ? Math.min(eta.getTime() - block, now.getTime() - 5 * 60_000) : name === 'Past Dept Time' ? now.getTime() - 10 * 60_000 : Math.max(eta.getTime() - block, now.getTime() + 5 * 60_000));
      const etdP = name === 'Arrived' || name === 'Flight Active' ? 'A' : 'P';
      const etaP = name === 'Arrived' ? 'A' : name === 'EDCT Issued' ? 'C' : 'E';
      flights.push({ acid: `${['ACA', 'JZA', 'WJA', 'POE', 'DAL', 'UAL', 'AAL', 'TSC'][Math.floor(rnd() * 8)]}${100 + Math.floor(rnd() * 899)}`, type: ['A320', 'B38M', 'CRJ9', 'DH8D', 'E75L', 'B789', 'A21N'][Math.floor(rnd() * 7)], origin, etd: `${etdP}${dd(etd)}`, destination: id, eta: `${etaP}${dd(eta)}`, ete: '0', departureCenter: DEMO_CENTER[origin] ?? 'OTHER', majorAirline: 'ACA' });
    }
    timeBuckets.push({
      day: String(new Date(t).getUTCDate()).padStart(2, '0'), time: `${String(new Date(t).getUTCHours()).padStart(2, '0')}${String(new Date(t).getUTCMinutes()).padStart(2, '0')}`,
      counts: [...Object.entries(st).map(([name, count]) => ({ type: 'STATUS', name, count })), ...Object.entries(fixCounts).map(([name, count]) => ({ type: 'FIX', name, count }))],
      flights,
    });
  }
  const d = now;
  return { name: id, totalFlightCount: String(timeBuckets.length * 8), cancelledFlightCount: 3, dateTime: `${String(d.getUTCDate()).padStart(2, '0')}${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`, month: String(d.getUTCMonth() + 1), day: String(d.getUTCDate()), year: String(d.getUTCFullYear()), defaultAarRate: String(aar), control: id === 'CYYZ' ? 'GDP' : 'No GDP', rates, fixes: [...fixes, 'OTHER'], timeBuckets };
}

/** DEMO NAT set — invented tracks around the current time, labelled as demonstration data everywhere it shows. */
export function demoTracks(now = new Date()): TrackSet[] {
  const from = topOfHour(h(now, -2)), to = h(from, 7);
  const v = (d: Date) => `${MON[d.getUTCMonth()]} ${pad(d.getUTCDate())}/${hhmm(d)}`;
  const text = [
    'NAT-1/1 TRACKS FLS 340/400 INCLUSIVE', `${v(from)} TO ${v(to)}`, 'PART ONE OF ONE PARTS-',
    'P DEMOA 49/50 51/40 53/30 54/20 DEMOB', 'EAST LVLS 340 350 360 370 380 390 400', 'WEST LVLS NIL', 'EUR RTS EAST NIL', 'NAR NIL-',
    'Q DEMOC 4730/50 4930/40 5130/30 5230/20 DEMOD', 'EAST LVLS 340 350 360 370 380 390 400', 'WEST LVLS NIL', 'EUR RTS EAST NIL', 'NAR NIL-',
    'R DEMOE 46/50 48/40 50/30 51/20 DEMOF', 'EAST LVLS 350 360 370 380', 'WEST LVLS NIL', 'EUR RTS EAST NIL', 'NAR NIL-',
    'REMARKS:', '1.TMI IS 999. DEMONSTRATION DATA - NOT A REAL TRACK MESSAGE.', 'END OF PART ONE OF ONE PARTS',
  ].join('\n');
  return [parseTrackMessage(text, { ref: now, issuer: 'DEMO', notam: 'DEMO', origin: 'demo', updated: from.toISOString() })];
}

/** DEMO ETA log: as if Vigie had seen each controlled demo flight 40 min before control, at an ETA 10–70 min
 *  earlier than its CTA. Demonstration only — live mode builds the log from real readings. */
export function demoEtaLog(d: DemandAirport, now = Date.now()): EtaLog {
  let seed = 7, renamed = false;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const fmt = (ms: number) => { const x = new Date(ms); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCHours()).padStart(2, '0')}${String(x.getUTCMinutes()).padStart(2, '0')}`; };
  const before: DemandAirport = {
    ...d,
    buckets: d.buckets.map(b => ({ ...b, flights: b.flights.map(f => {
      if (!f.eta.startsWith('C') || !f.etaIso) return f;
      const pre = Date.parse(f.etaIso) - (10 + Math.floor(rnd() * 60)) * 60_000;
      // one flight first listed with a leading zero in its flight number (as the AADC sometimes does): merged later
      const acid = !renamed && /^[A-Z]{3}\d/.test(f.acid) ? ((renamed = true), f.acid.replace(/^([A-Z]{3})(\d)/, '$10$2')) : f.acid;
      return { ...f, acid, eta: `E${fmt(pre)}`, etaIso: new Date(pre).toISOString() };
    }) })),
  };
  const log = updateEtaLog(updateEtaLog({}, before, now - 40 * 60_000), d, now);
  for (const r of Object.values(log)) r.gndAt = r.offAt ?? r.lastSeen; // as if Vigie had watched each demo flight up to its departure
  return log;
}
