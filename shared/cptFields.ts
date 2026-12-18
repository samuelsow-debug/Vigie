export const fields = ['plan','mode','fromZ','untilZ','aar','dep','arrRwy','depRwy','wind','mrs','intervalSec','dpd','primary','secondary'] as const;
export type Row = Record<typeof fields[number], string>;

// The image is decoded and repacked in the browser before base64 transport.
export const maxOcrBytes = 2_800_000;
export type CptScan = { airport: string; timeBasis: 'UTC' | ''; date: string; rows: Row[] };
