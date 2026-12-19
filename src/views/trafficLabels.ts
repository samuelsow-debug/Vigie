// One screen-space layout for both traffic feeds, scoped to this Leaflet map.
// Only the text moves. The underlying marker, hit target and trail stay georeferenced.
import type L from 'leaflet';
import { watchLabelDrag } from './trafficLabelDrag';

type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
type Offset = readonly [number, number];
type Placement = { slot: Offset; box: Rect; manual?: boolean };
type Target = {
  marker: HTMLElement; label: HTMLElement; x: number; y: number; w: number; h: number;
  priority: number; left: boolean; previous?: Offset; pin?: Offset;
};

// Bucket by screen area so checking a candidate doesn't scan the entire feed.
class Occupied {
  private cells = new Map<number, Rect[]>();

  private visit(r: Rect, insert: boolean) {
    for (let y = Math.floor(r.top / 48); y <= Math.floor(r.bottom / 48); y++) {
      for (let x = Math.floor(r.left / 96); x <= Math.floor(r.right / 96); x++) {
        const key = y * 65536 + x;
        const cell = this.cells.get(key);
        if (insert) {
          if (cell) cell.push(r); else this.cells.set(key, [r]);
        } else if (cell?.some(b => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)) {
          return true;
        }
      }
    }
    return false;
  }
  add(r: Rect, pad = 0) {
    this.visit({ left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad }, true);
  }
  overlaps(r: Rect) { return this.visit(r, false); }
}

// Anchor at the near end of the label. Try adjacent positions before using a leader.
function offsets(left: boolean, gap = 14): Offset[] {
  const side = left ? -1 : 1;
  const slots: Offset[] = [[gap * side, 0], [-gap * side, 0]];
  for (const d of [26, 52, 78, 104]) {
    // Leave space between diagonal labels for more aircraft in a tight group.
    for (const dy of [-d, d]) {
      for (const sign of [side, -side]) slots.push([sign * (18 + Math.round(d / 3)), dy]);
      if (d >= 52) slots.push([0, dy]);
    }
    if (d === 26) slots.push([32 * side, 0], [-32 * side, 0]);
    else {
      for (const dy of [0, -d / 2, d / 2]) {
        for (const sign of [side, -side]) slots.push([sign * d, dy]);
      }
    }
  }
  return slots;
}
const rightSlots = offsets(false), leftSlots = offsets(true);
const emergencySlots = offsets(false, 18);

// Keep the whole label on screen. If the drop hits a symbol or another pinned
// label, try nearby positions before falling back to automatic placement.
function* manualPositions(t: Target, bounds: Rect, pin: Offset): Generator<Placement> {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const cx = t.x + pin[0], cy = t.y + pin[1];
  for (const radius of [0, 16, 32, 52, 80]) {
    for (let i = 0; i < (radius ? 8 : 1); i++) {
      const x = cx + Math.round(radius * Math.sin(i * Math.PI / 4));
      const y = cy - Math.round(radius * Math.cos(i * Math.PI / 4));
      const left = clamp(x - t.w / 2, bounds.left, bounds.right - t.w);
      const top = clamp(y - t.h / 2, bounds.top, bounds.bottom - t.h);
      const box = { left, top, right: left + t.w, bottom: top + t.h };
      // Closest point on the label edge, measured from the actual aircraft.
      const dx = clamp(t.x, left, box.right) - t.x, dy = clamp(t.y, top, box.bottom) - t.y;
      if (Math.hypot(dx, dy) >= 24) yield { slot: [dx, dy], box, manual: true };
    }
  }
}

// Do not cross text or a marker centre. For automatic placement also prefer
// a route clear of the margins around other symbols and their leaders.
function lineStatus(t: Target, slot: Offset, reserved: Occupied, busy?: Occupied) {
  const [dx, dy] = slot, length = Math.hypot(dx, dy);
  let obstructed = false;
  for (let d = 15; d < length; d += 5) {
    const px = t.x + dx * d / length, py = t.y + dy * d / length;
    const point = { left: px - 1, right: px + 1, top: py - 1, bottom: py + 1 };
    if (reserved.overlaps(point)) return 'blocked';
    if (d >= (t.priority === 3 ? 26 : 22) && busy?.overlaps(point)) obstructed = true;
  }
  return obstructed ? 'obstructed' : 'clear';
}

function place(t: Target, bounds: Rect, busy: Occupied, reserved: Occupied): Placement | undefined {
  if (t.pin && t.w <= bounds.right - bounds.left && t.h <= bounds.bottom - bounds.top) {
    for (const candidate of manualPositions(t, bounds, t.pin)) {
      if (!busy.overlaps(candidate.box) && !reserved.overlaps(candidate.box) &&
          lineStatus(t, candidate.slot, reserved) === 'clear') return candidate;
    }
  }
  const slots = t.priority === 3 ? emergencySlots : t.left ? leftSlots : rightSlots;
  // Keep a working side between reports. Return to a short adjacent label when space opens.
  const previousIndex = t.previous ? slots.indexOf(t.previous) : -1;
  const candidates = previousIndex > 0 ? slots.slice() : slots;
  if (previousIndex > 0) {
    candidates.splice(previousIndex, 1);
    candidates.splice(previousIndex === 1 ? 0 : 2, 0, slots[previousIndex]);
  }
  let fallback: Placement | undefined;
  for (const slot of candidates) {
    const [dx, dy] = slot;
    const x = t.x + dx, y = t.y + dy;
    const left = x - (dx < 0 ? t.w : dx === 0 ? t.w / 2 : 0);
    const top = y - (dx === 0 ? (dy < 0 ? t.h : 0) : t.h / 2);
    const box = { left, top, right: left + t.w, bottom: top + t.h };
    if (left < bounds.left || box.right > bounds.right || top < bounds.top || box.bottom > bounds.bottom ||
        busy.overlaps(box) || reserved.overlaps(box)) continue;
    const status = lineStatus(t, slot, reserved, busy);
    if (status === 'blocked') continue;
    if (status === 'obstructed' || (t.pin && Math.hypot(dx, dy) < 24)) { fallback ??= { slot, box }; continue; }
    return { slot, box };
  }
  return fallback;
}

function layout(map: L.Map, previous: WeakMap<HTMLElement, Offset>, drag: ReturnType<typeof watchLabelDrag>) {
  const host = map.getContainer();
  if (map.getZoom() < 8) return;
  const markers = host.querySelectorAll<HTMLElement>('.leaflet-marker-icon.ac');
  if (!markers.length) return;
  const view = host.getBoundingClientRect();
  if (!view.width || !view.height) return;
  const bounds = { left: view.left + 3, top: view.top + 3, right: view.right - 3, bottom: view.bottom - 3 };
  const busy = new Occupied(), reserved = new Occupied();
  const targets: Target[] = [];
  const hidden: HTMLElement[] = [];

  // Finish all DOM reads before the first write. Measure real fonts, including AirSit padding.
  const wrap = host.closest('.mapwrap') ?? host;
  for (const el of wrap.querySelectorAll('.leaflet-control, .map-tools, .layerpanel, .timebar, .ap-label')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height) busy.add(r, 3);
  }
  for (const marker of markers) {
    const label = marker.querySelector<HTMLElement>('.ac-l');
    const icon = marker.getBoundingClientRect();
    if (icon.right < view.left || icon.left > view.right || icon.bottom < view.top || icon.top > view.bottom) {
      if (label) hidden.push(label);
      continue;
    }
    const classes = marker.classList;
    const priority = classes.contains('ac-em') ? 3 : classes.contains('ac-arr') || classes.contains('ac-dep') ? 2 :
      classes.contains('ac-gnd') ? 0 : 1;
    busy.add(icon, priority === 3 ? 7 : 4);
    const x = icon.left + icon.width / 2, y = icon.top + icon.height / 2;
    // A leader may graze a symbol's edge but must not run through its centre.
    reserved.add({ left: x, right: x, top: y, bottom: y }, 7);
    if (!label) continue; // Aircraft without tags still reserve space for their symbols.
    const size = label.getBoundingClientRect();
    targets.push({ marker, label, x, y,
      w: Math.ceil(size.width), h: Math.ceil(size.height), priority, left: classes.contains('as-left'),
      previous: previous.get(marker), pin: drag.offset(marker, x, y) });
  }

  // Emergencies first, then manual positions, then the automatic layout.
  const rank = (t: Target) => t.priority === 3 ? 4 : t.pin ? 3 : t.priority;
  targets.sort((a, b) => rank(b) - rank(a));
  for (const t of targets) {
    const placement = place(t, bounds, busy, reserved);
    if (!placement) { hidden.push(t.label); continue; }
    const { slot, box } = placement;
    const [dx, dy] = slot;
    reserved.add(box, 4);
    const distance = Math.hypot(dx, dy);
    // Keep later labels clear of this leader, too.
    for (let d = 14; d < distance; d += 5) {
      const px = t.x + dx * d / distance, py = t.y + dy * d / distance;
      busy.add({ left: px, top: py, right: px, bottom: py }, 3);
    }
    const { label, marker } = t;
    if (!placement.manual) previous.set(marker, slot);
    label.toggleAttribute('data-manual', !!placement.manual);
    label.toggleAttribute('data-dragging', drag.dragging(marker));
    label.dataset.side = dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'above' : 'below';
    label.style.left = `calc(50% + ${box.left - t.x}px)`;
    label.style.top = `calc(50% + ${box.top + t.h / 2 - t.y}px)`;
    label.style.setProperty('--leader-x', (t.x + dx - box.left) + 'px');
    label.style.setProperty('--leader-y', (t.y + dy - box.top) + 'px');
    label.style.setProperty('--leader-length', Math.max(0, distance - 14) + 'px');
    label.style.setProperty('--leader-angle', Math.atan2(-dy, -dx) + 'rad');
  }
  // No room: retain the aircraft and the existing tap/hover details. Retry next pass.
  for (const label of hidden) delete label.dataset.side;
}

export function watchTrafficLabels(map: L.Map) {
  const previous = new WeakMap<HTMLElement, Offset>();
  const host = map.getContainer();
  let pending = false, zooming = false, stopped = false;
  const schedule = () => {
    // Batch both feeds after Leaflet has updated the icons, before the next paint.
    if (pending || stopped) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (zooming || stopped) return;
      layout(map, previous, drag);
      host.classList.remove('ac-zooming');
    });
  };
  const drag = watchLabelDrag(host, schedule);
  const startZoom = () => { zooming = true; host.classList.add('ac-zooming'); };
  const endZoom = () => { zooming = false; schedule(); };
  const events = 'trafficupdate moveend resize';
  map.on(events, schedule).on('zoomstart', startZoom).on('zoomend', endZoom);
  window.addEventListener('resize', schedule);
  document.fonts.addEventListener('loadingdone', schedule);
  const controls = new MutationObserver(schedule);
  if (host.parentElement) controls.observe(host.parentElement, { childList: true });
  return () => {
    stopped = true;
    drag.dispose();
    map.off(events, schedule).off('zoomstart', startZoom).off('zoomend', endZoom);
    window.removeEventListener('resize', schedule);
    document.fonts.removeEventListener('loadingdone', schedule);
    controls.disconnect();
  };
}
