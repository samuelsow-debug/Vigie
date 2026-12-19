// Leaflet reuses the marker div but can replace its label on every report.
// Keep the user's offset for the life of that track, never in saved preferences.
type Offset = readonly [number, number];
type Drag = {
  marker: HTMLElement; pointer: number; startX: number; startY: number;
  grabX: number; grabY: number; centre?: Offset;
};

export function watchLabelDrag(host: HTMLElement, redraw: () => void) {
  const controller = new AbortController();
  watchAircraftTaps(host, controller.signal);
  const pins = new WeakMap<HTMLElement, Offset>();
  let drag: Drag | undefined;
  let tap: { marker: HTMLElement; time: number } | undefined;
  let frame = 0, suppressUntil = 0;
  const labelOf = (e: Event) => e.target instanceof Element && e.target.closest<HTMLElement>('.ac-l[data-side]');

  function finish() {
    if (!drag) return;
    const { pointer } = drag;
    drag = undefined;
    if (host.hasPointerCapture(pointer)) host.releasePointerCapture(pointer);
    cancelAnimationFrame(frame);
    frame = 0;
    redraw();
  }

  function cancel() {
    tap = undefined;
    finish();
  }

  function down(e: PointerEvent) {
    suppressUntil = 0;
    if (drag || !e.isPrimary) { cancel(); return; }
    const label = labelOf(e);
    if (!label || e.button !== 0) { tap = undefined; return; }
    e.preventDefault();
    e.stopPropagation();
    const box = label.getBoundingClientRect();
    drag = { marker: label.parentElement!, pointer: e.pointerId, startX: e.clientX, startY: e.clientY,
      grabX: e.clientX - box.left - box.width / 2, grabY: e.clientY - box.top - box.height / 2 };
    // Capture on the map so changing the callsign or moving off the label won't end the drag.
    host.setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (!drag.centre && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
    drag.centre = [e.clientX - drag.grabX, e.clientY - drag.grabY];
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); });
  }

  function up(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { marker } = drag;
    suppressUntil = e.timeStamp + 500;
    if (drag.centre) {
      const icon = marker.getBoundingClientRect();
      pins.set(marker, [drag.centre[0] - icon.left - icon.width / 2, drag.centre[1] - icon.top - icon.height / 2]);
      tap = undefined;
    } else if (tap?.marker === marker && e.timeStamp - tap.time < 400) {
      pins.delete(marker);
      tap = undefined;
    } else tap = { marker, time: e.timeStamp };
    finish();
  }

  // Leaflet also listens to native touch/mouse events. Leave two-finger zoom
  // and touches starting on the map or aircraft symbol to the map handlers.
  function block(e: Event) {
    if (e.type === 'touchstart' && (e as TouchEvent).touches.length > 1) return;
    const afterCapture = (e.type === 'click' || e.type === 'dblclick') && e.timeStamp < suppressUntil;
    if (!labelOf(e) && !drag && !afterCapture) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  }
  const lost = (e: PointerEvent) => { if (drag?.pointer === e.pointerId) cancel(); };
  const options = { capture: true, signal: controller.signal, passive: false };
  host.addEventListener('pointerdown', down, options);
  host.addEventListener('pointermove', move, options);
  host.addEventListener('pointerup', up, options);
  host.addEventListener('pointercancel', lost, options);
  host.addEventListener('lostpointercapture', lost, options);
  for (const type of ['touchstart', 'mousedown', 'click', 'dblclick', 'contextmenu', 'mouseover']) {
    host.addEventListener(type, block, options);
  }
  window.addEventListener('blur', cancel, { signal: controller.signal });
  return {
    offset(marker: HTMLElement, x: number, y: number): Offset | undefined {
      if (drag?.marker === marker && drag.centre) return [drag.centre[0] - x, drag.centre[1] - y];
      return pins.get(marker);
    },
    dragging: (marker: HTMLElement) => drag?.marker === marker && !!drag.centre,
    dispose: () => { controller.abort(); cancel(); },
  };
}

// WebKit can retarget the compatibility click from an aircraft SVG to the map
// canvas. Keep the original Leaflet marker (its children can change on refresh).
function watchAircraftTaps(host: HTMLElement, signal: AbortSignal) {
  let pending: { marker: HTMLElement; start: Touch; time: number } | undefined;
  const clear = () => { pending = undefined; };
  const options = { capture: true, passive: true, signal };
  host.addEventListener('touchstart', e => {
    clear();
    if (e.touches.length !== 1 || !(e.target instanceof Element) || e.target.closest('.ac-l')) return;
    const marker = e.target.closest<HTMLElement>('.leaflet-marker-icon.ac');
    if (marker) pending = { marker, start: e.touches[0], time: e.timeStamp };
  }, options);

  function moved(start: Touch, touch: Touch) {
    return touch.identifier !== start.identifier ||
      Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 5;
  }
  host.addEventListener('touchmove', e => {
    if (pending && (e.touches.length !== 1 || moved(pending.start, e.touches[0]))) clear();
  }, options);
  host.addEventListener('touchcancel', clear, options);
  window.addEventListener('blur', clear, { signal });
  host.addEventListener('touchend', e => {
    const tap = pending;
    clear();
    if (!tap || e.touches.length || e.changedTouches.length !== 1 || moved(tap.start, e.changedTouches[0]) ||
        e.timeStamp - tap.time >= 500 || !host.contains(tap.marker) || !e.cancelable) return;
    // Replace only the browser's synthetic click. Leaflet still gets touchend.
    e.preventDefault();
    tap.marker.click();
  }, { ...options, passive: false });
}
