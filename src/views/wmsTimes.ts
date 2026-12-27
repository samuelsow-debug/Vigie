interface Dim { start: string; end: string; step: string; default: string | null }
export interface WmsInfo { layer: string; time?: Dim | null; error?: string }

export function expandTimes(d: Dim | null | undefined): number[] {
  if (!d) return [];
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(d.step);
  const stepMs = m ? ((Number(m[1] ?? 0) * 60) + Number(m[2] ?? 0)) * 60000 : 0;
  const a = Date.parse(d.start), b = Date.parse(d.end);
  if (!stepMs || isNaN(a) || isNaN(b)) return [];
  const out: number[] = [];
  for (let x = a; x <= b && out.length < 400; x += stepMs) out.push(x);
  return out;
}
