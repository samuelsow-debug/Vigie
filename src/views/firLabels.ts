// FIR / ARTCC names written along their boundaries, inside each area, the way ForeFlight shows them
// ("EDMONTON (CZEG)" on one side of a line, "WINNIPEG (CZWG)" on the other). Positions are worked out in screen
// pixels for the current zoom and laid out again after every zoom or pan.
import L from 'leaflet';

export interface EdgeLabel { x: number; y: number; angle: number }
type P = [number, number];

/** Signed shoelace area in screen coordinates (y down): > 0 means the ring runs clockwise on screen. */
export function screenArea(ring: P[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; a += x1 * y2 - x2 * y1; }
  return a / 2;
}

/** Point and running length along a polyline at arc length s. */
function along(ring: P[], cum: number[], s: number): P {
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1] || 1, t = Math.min(1, Math.max(0, (s - cum[i - 1]) / seg));
  return [ring[i - 1][0] + (ring[i][0] - ring[i - 1][0]) * t, ring[i - 1][1] + (ring[i][1] - ring[i - 1][1]) * t];
}

/**
 * Where to write a label of `width` px along a closed ring (screen pixels): every `spacing` px, only where the
 * boundary is nearly straight over the label's length, offset `inset` px towards the inside, text kept upright.
 * `visible` limits labels to the part of the ring on screen.
 */
export function edgeLabelPositions(ring: P[], width: number, opts: { spacing?: number; inset?: number; visible?: (x: number, y: number) => boolean; max?: number } = {}): EdgeLabel[] {
  const { spacing = 520, inset = 9, visible = () => true, max = 12 } = opts;
  const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring : [...ring, ring[0]];
  if (pts.length < 3) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  if (total < width * 1.6) return [];
  const cw = screenArea(pts) > 0;
  const out: EdgeLabel[] = [];
  const half = width / 2 + 6;
  for (let s0 = Math.min(spacing / 3, total / 2); s0 < total - half && out.length < max; s0 += spacing) {
    // slide forward a little to find a straight stretch
    for (let tries = 0, s = s0; tries < 8 && s < total - half; tries++, s += 45) {
      if (s < half) continue;
      const a = along(pts, cum, s - half), b = along(pts, cum, s + half), m = along(pts, cum, s);
      const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (chord < 0.93 * 2 * half) continue;
      const dx = (b[0] - a[0]) / chord, dy = (b[1] - a[1]) / chord;
      const nx = cw ? -dy : dy, ny = cw ? dx : -dx; // towards the inside
      const x = m[0] + nx * inset, y = m[1] + ny * inset;
      if (!visible(x, y)) continue;
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle > 90) angle -= 180; else if (angle < -90) angle += 180;
      out.push({ x, y, angle: Math.round(angle * 10) / 10 });
      break;
    }
  }
  return out;
}

export interface Labelled { text: string; kind: 'fir' | 'artcc'; code: string; rings: L.LatLng[][] }

/** Keeps a group of rotated text markers in step with the map; returns a function to add more areas. */
export function edgeLabelLayer(): { group: L.LayerGroup; add: (items: Labelled[]) => void } {
  const group = L.layerGroup();
  const items: Labelled[] = [];
  const marks = L.layerGroup();
  let map: L.Map | null = null;
  const redraw = () => {
    marks.clearLayers();
    if (!map) return;
    const size = map.getSize(), pad = 20;
    const tl = map.containerPointToLayerPoint([0, 0]);
    let n = 0;
    for (const it of items) {
      const width = it.text.length * 6.6 + 8;
      for (const ring of it.rings) {
        if (n > 160) return;
        const pts = ring.map(ll => { const p = map!.latLngToLayerPoint(ll); return [p.x, p.y] as P; });
        const vis = (x: number, y: number) => x > tl.x + pad && y > tl.y + pad && x < tl.x + size.x - pad && y < tl.y + size.y - pad;
        for (const l of edgeLabelPositions(pts, width, { visible: vis })) {
          n++;
          const ll = map.layerPointToLatLng([l.x, l.y]);
          L.marker(ll, {
            interactive: false, keyboard: false,
            icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="fir-edge ${it.kind}" data-code="${it.code}" style="transform:translate(-50%,-50%) rotate(${l.angle}deg)">${it.text}</span>` }),
          }).addTo(marks);
        }
      }
    }
  };
  group.addLayer(marks);
  group.on('add', () => { map = (group as unknown as { _map: L.Map })._map; map.on('zoomend moveend', redraw); redraw(); });
  group.on('remove', () => { map?.off('zoomend moveend', redraw); map = null; marks.clearLayers(); });
  return { group, add: (more: Labelled[]) => { items.push(...more); redraw(); } };
}

const ARTCC_ICAO: Record<string, string> = { ZAN: 'PAZA', ZHN: 'PHZH', ZSU: 'TJZS', ZUA: 'PGZU' };

/** "EDMONTON (CZEG)", "SEATTLE (KZSE)", "OAKLAND OCEANIC (KZAK)"; null for areas outside Canada and the US. */
export function boundaryLabel(props: Record<string, unknown>, kind: 'ARTCC' | 'FIR'): string | null {
  const id = String(props.IDENT ?? '').trim().toUpperCase();
  const name = String(props.NAME ?? '').replace(/\s+/g, ' ').trim().toUpperCase().replace(/\s+(FIR|ARTCC|CENTER|CENTRE)$/, '');
  if (!id || !name) return null;
  if (kind === 'ARTCC') return `${name} (${ARTCC_ICAO[id] ?? (id.length === 3 ? `K${id}` : id)})`;
  const country = String(props.COUNTRY ?? '');
  const canada = /canada/i.test(country) || /^CZ/.test(id);
  const us = /united states/i.test(country) || /^(KZ|PAZ|PHZ)/.test(id);
  if (!canada && !us) return null;
  if (canada && props.TYPE_CODE !== 'FIR') return null;
  return `${name} (${id})`;
}
