// Many explanations are tooltips: a title on a button or a label, the <title> of a drawing. They appear under a mouse
// and never under a finger. On a touch screen, touching and holding an element shows the same text in a bubble; the
// tap that follows is not passed on (holding explains, tapping acts); the next touch or a scroll removes the bubble.
const HOLD_MS = 450, MOVE_PX = 10, SHOW_MS = 7000;
/** Left alone: what is dragged by touching and holding (the reorder grip), and anything that asks for it. */
const SKIP = '.sc-grip, [draggable="true"], [data-no-tip]';

/** The explanation the nearest element carries, from the one touched up to the page. */
export function tipTextOf(start: Element | null): string {
  for (let e = start; e && e.tagName !== 'BODY' && e.tagName !== 'HTML'; e = e.parentElement) {
    if (e.matches(SKIP)) return '';
    const own = e.getAttribute('title');
    const drawn = own ? null : [...e.children].find(c => c.tagName.toLowerCase() === 'title' && c.namespaceURI === 'http://www.w3.org/2000/svg');
    const text = (own ?? drawn?.textContent ?? '').trim();
    if (text) return text;
  }
  return '';
}

/** Where the bubble goes: above the finger, centred on it, kept inside the screen; below when there is no room above. */
export function tipPlace(x: number, y: number, w: number, h: number, vw: number, vh: number): { left: number; top: number } {
  const left = Math.max(8, Math.min(vw - w - 8, x - w / 2));
  const above = y - h - 18;
  return { left, top: above >= 8 ? above : Math.min(vh - h - 8, y + 24) };
}

export function installTouchTips(doc: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null, hide: ReturnType<typeof setTimeout> | null = null;
  let bubble: HTMLElement | null = null, x0 = 0, y0 = 0, swallowUntil = 0;
  const win = doc.defaultView ?? window;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const remove = () => { if (hide) { clearTimeout(hide); hide = null; } bubble?.remove(); bubble = null; };
  const show = (text: string) => {
    remove();
    bubble = doc.createElement('div');
    bubble.className = 'touch-tip'; bubble.setAttribute('role', 'tooltip'); bubble.textContent = text;
    doc.body.appendChild(bubble);
    const r = bubble.getBoundingClientRect(), at = tipPlace(x0, y0, r.width, r.height, win.innerWidth, win.innerHeight);
    bubble.style.left = `${at.left}px`; bubble.style.top = `${at.top}px`;
    swallowUntil = Date.now() + 1500;
    hide = setTimeout(remove, SHOW_MS);
  };
  const down = (e: PointerEvent) => {
    cancel(); remove(); swallowUntil = 0;
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    const target = e.target instanceof Element ? e.target : null;
    x0 = e.clientX; y0 = e.clientY;
    timer = setTimeout(() => { timer = null; const text = tipTextOf(target); if (text) show(text); }, HOLD_MS);
  };
  const move = (e: PointerEvent) => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > MOVE_PX) cancel(); };
  const up = () => { cancel(); if (bubble) swallowUntil = Date.now() + 700; };
  const click = (e: Event) => { if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopPropagation(); } };
  const menu = (e: Event) => { if (bubble) e.preventDefault(); };
  const scroll = () => { cancel(); remove(); swallowUntil = 0; };
  doc.addEventListener('pointerdown', down, true); doc.addEventListener('pointermove', move, true);
  doc.addEventListener('pointerup', up, true); doc.addEventListener('pointercancel', scroll, true);
  doc.addEventListener('click', click, true); doc.addEventListener('contextmenu', menu, true); doc.addEventListener('scroll', scroll, true);
  return () => {
    cancel(); remove();
    doc.removeEventListener('pointerdown', down, true); doc.removeEventListener('pointermove', move, true);
    doc.removeEventListener('pointerup', up, true); doc.removeEventListener('pointercancel', scroll, true);
    doc.removeEventListener('click', click, true); doc.removeEventListener('contextmenu', menu, true); doc.removeEventListener('scroll', scroll, true);
  };
}
