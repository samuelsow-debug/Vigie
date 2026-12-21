// Shared domain types used by both the server (parsing/normalisation) and the client (display).

export type FlightCat = 'VFR' | 'MVFR' | 'IFR' | 'LIFR';
export type CloudCover = 'FEW' | 'SCT' | 'BKN' | 'OVC' | 'VV' | 'SKC' | 'CLR' | 'NSC' | 'NCD';

export interface CloudLayer {
  cover: CloudCover;
  /** Base in feet AGL; null when unknown (///) or for SKC/CLR/NSC */
  baseFt: number | null;
  type?: 'CB' | 'TCU';
}

export interface Wind {
  /** Direction the wind blows FROM, degrees TRUE (METAR/TAF convention). null when variable/unknown. */
  dir: number | null;
  variable: boolean; // VRB
  speed: number; // knots
  gust: number | null;
  /** Variable sector dddVddd (true degrees) */
  varFrom?: number;
  varTo?: number;
  calm: boolean;
  missing?: boolean;
}

export interface Visibility {
  sm: number | null; // statute miles
  /** P6SM (more than) */
  plus: boolean;
  /** M1/4SM (less than) */
  minus: boolean;
  raw: string;
}

export type TokenKind = 'type' | 'station' | 'time' | 'wind' | 'windvar' | 'vis' | 'rvr' | 'wx' | 'cloud' | 'temp' | 'altim' | 'rmk' | 'group' | 'period' | 'other';

export interface Token {
  text: string;
  start: number; // offset in normalised raw
  end: number;
  kind: TokenKind;
  /** set when this token drives the flight category */
  drives?: FlightCat;
}

export interface Conditions {
  wind: Wind | null;
  vis: Visibility | null;
  wx: string[];
  clouds: CloudLayer[];
  ceilingFt: number | null; // null = no ceiling (no BKN/OVC/VV)
  cavok: boolean;
  nsw?: boolean;
  /** non-convective low-level wind shear forecast (TAF), as written: WS015/27045KT */
  shear?: string;
}

export interface CatResult {
  cat: FlightCat | null;
  byVis: FlightCat | null;
  byCeiling: FlightCat | null;
  /** which element(s) set the category */
  drivers: Array<'vis' | 'ceiling'>;
  /** true when vis or ceiling unknown */
  partial: boolean;
}

export interface Metar extends Conditions {
  raw: string;
  station: string;
  type: 'METAR' | 'SPECI';
  time: string; // ISO UTC
  auto: boolean;
  cor: boolean;
  tempC: number | null;
  dewC: number | null;
  altimInHg: number | null;
  altimHpa: number | null;
  rvr: string[];
  remarks: string;
  tokens: Token[];
  cat: CatResult;
  errors: string[];
}

export type TafGroupKind = 'BASE' | 'FM' | 'BECMG' | 'TEMPO' | 'PROB';

export interface TafGroup {
  idx: number;
  kind: TafGroupKind;
  prob?: number; // 30 / 40
  /** PROB30 TEMPO combination */
  probTempo?: boolean;
  from: string; // ISO
  to: string; // ISO (end of group's validity: next FM, end of BECMG/TEMPO period, or TAF end)
  raw: string;
  /** Elements explicitly stated in the group */
  stated: Partial<Conditions>;
  /** Resulting conditions (stated merged onto prevailing at group start) */
  cond: Conditions;
  cat: CatResult;
  tokens: Token[];
}

export interface TafSegment {
  from: string;
  to: string;
  cond: Conditions;
  cat: CatResult;
  groupIdx: number;
  /** BECMG transition window: conditions changing between previous and cond */
  transition?: boolean;
}

export interface Taf {
  raw: string;
  station: string;
  issued: string;
  validFrom: string;
  validTo: string;
  amended: boolean;
  corrected: boolean;
  /** the bulletin cancels the TAF (CNL): it forecasts nothing */
  cancelled?: boolean;
  groups: TafGroup[];
  /** Prevailing timeline (BASE/FM/BECMG), contiguous from validFrom to validTo */
  prevailing: TafSegment[];
  remarks: string;
  errors: string[];
}

export type NotamCategory =
  | 'RWY_CLOSURE'
  | 'RWY_PARTIAL'
  | 'RWY'
  | 'TWY'
  | 'APRON'
  | 'NAV'
  | 'LIGHTING'
  | 'AD'
  | 'RSC'
  | 'AIRSPACE'
  | 'PROC'
  | 'OBST'
  | 'OTHER';

export interface NotamInterval {
  start: string;
  end: string | null; // null = open (PERM / no end)
  estEnd?: boolean;
}

export interface Notam {
  id: string; // E7504/26
  kind: 'N' | 'R' | 'C';
  ref?: string; // replaced/cancelled NOTAM id
  fir: string | null;
  qcode: string | null; // e.g. MRLC (without the leading Q)
  scope: string | null; // A, E, W, AE ...
  locations: string[]; // A) item
  start: string; // B)
  end: string | null; // C) (null = PERM or missing)
  endEst: boolean;
  perm: boolean;
  schedule: string | null; // D)
  scheduleParsed: boolean;
  intervals: NotamInterval[]; // expanded active periods (clipped to B–C)
  text: string; // E) english
  textFr: string | null;
  lower: string | null; // F)
  upper: string | null; // G)
  raw: string;
  category: NotamCategory;
  subjects: string[]; // e.g. RWY 06R/24L, TWY B
  /** relation of this notice to the requested airport */
  relation: 'AD' | 'FIR' | 'AREA';
  queriedFor: string; // airport the notice was retrieved for
  issued: string | null;
  source: string;
  errors: string[];
}

export interface RscReport {
  /** one runway ("06L") or both ends of it ("03/21", reported as a whole without codes) */
  rwy: string;
  codes: string; // 6/6/6, empty when the runway is reported as a whole
  desc: string;
  /** the sentences after the thirds: width, treatment, remaining width, remarks */
  remarks?: string;
  validText?: string;
  sourceId: string;
}

export interface AtisBulletin {
  station: string;
  source: string; // aeroview | arinc | custom | manual | fixture
  kind: 'ARR' | 'DEP' | 'COMBINED';
  letter: string | null;
  broadcastTime: string | null; // ISO, from the bulletin text itself
  retrievedAt: string; // ISO, when we fetched it
  raw: string;
  /** ICAO identifier found in the bulletin's own header (may differ from the requested station) */
  headerStation: string | null;
  /** true when the bulletin's header names a different airport than the one requested — never usable */
  stationMismatch: boolean;
  /** qualifiers attached to runways in the bulletin, e.g. { '26R': ['PRI'], '24L': ['IFR', 'VFR'] } */
  qualifiers: Record<string, string[]>;
  arrRunways: string[];
  depRunways: string[];
  /** runway statements that apply to both arrivals and departures (e.g. LDG AND DEP RWY 23 AND 24R) */
  bothRunways: string[];
  approaches: string[];
  /** arrival runways inferred from approach statements only */
  arrInferred: boolean;
  cat23: { reported: boolean; text: string | null; negative: boolean };
  /** low visibility procedures or operations stated as in effect */
  lvp?: boolean;
  rsc: string[];
  notes: string[];
  warnings: string[];
}

export interface SourceStatus {
  source: string;
  ok: boolean;
  ms?: number;
  error?: string;
  fetchedAt?: string; // when the upstream was actually contacted
  cached?: boolean;
  url?: string;
  note?: string;
}
