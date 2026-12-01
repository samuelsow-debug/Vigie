// FIR / ARTCC names written along their boundaries, inside each area, the way ForeFlight shows them
// ("EDMONTON (CZEG)" on one side of a line, "WINNIPEG (CZWG)" on the other). Positions are worked out in screen
// pixels for the current zoom and laid out again after every zoom or pan; a name is skipped where it would cover
// another one.
import L from 'leaflet';
import { boxesOverlap, edgeLabelPositions } from './firLabelGeom';

type P = [number, number];
export { boundaryLabel } from './firLabelGeom';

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
    const size = map.getSize(), pad = 24;
    const tl = map.containerPointToLayerPoint([0, 0]);
    const placed: Array<{ x: number; y: number; w: number; h: number; angle: number }> = [];
    // the map's own controls (time slider, "open this view in" bar, zoom buttons) count as names already written,
    // so no label is hidden underneath them
    const host = map.getContainer(), hr = host.getBoundingClientRect();
    for (const el of (host.closest('.mapwrap') ?? host).querySelectorAll('.timebar, .map-ext, .leaflet-control-zoom')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const c = map.containerPointToLayerPoint([r.left - hr.left + r.width / 2, r.top - hr.top + r.height / 2]);
      placed.push({ x: c.x, y: c.y, w: r.width + 8, h: r.height + 8, angle: 0 });
    }
    const reserved = placed.length;
    // a boundary stretch under a control is not a place for a name: the name goes on the part that shows
    const under = (x: number, y: number) => placed.slice(0, reserved).some(b => Math.abs(x - b.x) < b.w / 2 + 18 && Math.abs(y - b.y) < b.h / 2 + 18);
    const vis = (x: number, y: number) => x > tl.x + pad && y > tl.y + pad && x < tl.x + size.x - pad && y < tl.y + size.y - pad && !under(x, y);
    for (const it of items) {
      const width = it.text.length * 6.6 + 8;
      for (const ring of it.rings) {
        if (placed.length - reserved >= 160) return;
        const pts = ring.map(ll => { const p = map!.latLngToLayerPoint(ll); return [p.x, p.y] as P; });
        for (const l of edgeLabelPositions(pts, width, { visible: vis })) {
          const box = { x: l.x, y: l.y, w: width + 10, h: 16, angle: l.angle };
          if (placed.some(o => boxesOverlap(o, box))) continue; // another name is already written there
          placed.push(box);
          L.marker(map.layerPointToLatLng([l.x, l.y]), {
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
  const rank = (x: Labelled) => (/^CZ/.test(x.code) ? 0 : x.kind === 'artcc' ? 1 : 2);
  return { group, add: (more: Labelled[]) => { items.push(...more); items.sort((a, b) => rank(a) - rank(b)); redraw(); } };
}

