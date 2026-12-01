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
    const vis = (x: number, y: number) => x > tl.x + pad && y > tl.y + pad && x < tl.x + size.x - pad && y < tl.y + size.y - pad;
    const placed: Array<{ x: number; y: number; w: number; h: number; angle: number }> = [];
    for (const it of items) {
      const width = it.text.length * 6.6 + 8;
      for (const ring of it.rings) {
        if (placed.length >= 160) return;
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

