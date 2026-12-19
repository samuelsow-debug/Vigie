// Card opened by clicking an aircraft of the live-traffic layer: what adsb.lol gives, and a button that asks
// Flightradar24 (paid credits, through the Vigie server) for the flight number, origin, destination and ETA.
// Nothing is asked until the button is pressed; an answer is kept for this page (no second charge), and the server
// keeps it 10 minutes too. Demonstration mode never calls Flightradar24.
import L from 'leaflet';
import { aircraftLink } from './aircraftLink';
import { FR24_CREDITS_EMPTY, FR24_CREDITS_FULL, altLabel, esc, fr24Query, zuluHhmm, type Fr24Result, type T, type TrafficAc } from '../../shared/traffic';

const seen = new Map<string, Fr24Result>();
const keyOf = (x: TrafficAc) => { const q = fr24Query(x.c, x.r); return q ? (q.callsigns ? 'cs:' + q.callsigns : 'reg:' + q.registrations) : null; };

export function fr24Html(r: Fr24Result, id: string, t: T, fromPage: boolean): string {
  if (r.error) return `<p class="fr24-err">${esc(t('tf.fr24.err', { e: r.error }))}</p>${r.credits ? `<p class="muted small">${esc(t('tf.fr24.cost', { t: zuluHhmm(r.fetchedAt) ?? '', n: r.credits }))}</p>` : ''}`;
  if (!r.configured) return `<p class="muted">${esc(t('tf.fr24.noKey'))}</p>`;
  const when = zuluHhmm(r.fetchedAt) ?? '';
  const cost = fromPage || r.cached ? t('tf.fr24.copy', { t: when }) : t('tf.fr24.cost', { t: when, n: r.credits });
  if (!r.found || !r.flight) return `<p>${esc(t('tf.fr24.none', { id }))}</p><p class="muted small">${esc(cost)}</p>`;
  const f = r.flight;
  const rows: string[] = [];
  if (f.flight || f.callsign) rows.push(esc(t('tf.fr24.flight', { f: [f.flight, f.callsign].filter(Boolean).join(' · ') })));
  if (f.orig || f.dest) rows.push(`<b class="fr24-route">${esc(f.orig ?? '?')} → ${esc(f.dest ?? '?')}</b>`);
  const eta = zuluHhmm(f.eta);
  if (eta) rows.push(esc(t('tf.fr24.eta', { t: eta })));
  const op = f.operating ?? f.painted;
  if (op) rows.push(esc(t('tf.fr24.op', { a: op })));
  if (f.type || f.reg) rows.push(esc([f.type, f.reg].filter(Boolean).join(' · ')));
  return `<div class="fr24-rows">${rows.join('<br>')}</div><p class="muted small">${esc(cost)}</p>`;
}

/** Open the card for one aircraft at its position (it stays open while the traffic layer refreshes). */
export function openAircraftCard(map: L.Map, x: TrafficAc, o: { demo: boolean; t: T; lang: 'en' | 'fr'; note?: string | null }): L.Popup {
  const { t } = o;
  const id = x.c ?? x.r ?? x.h.toUpperCase();
  const el = document.createElement('div');
  el.className = 'fr24-card';
  el.dataset.fr24Card = id;
  const head = [x.t, x.r].filter(Boolean).join(' · ');
  el.innerHTML = `<b>${esc(id)}</b>${head ? ` <span class="muted">${esc(head)}</span>` : ''}<br><span class="muted">${esc(altLabel(x.a, o.lang))}${x.gs != null ? ` · ${Math.round(x.gs)} kt` : ''} · ${esc(t('tf.fr24.at'))}</span>`;
  if (o.note) { const n = document.createElement('p'); n.className = 'fr24-role'; n.textContent = o.note; el.appendChild(n); }
  if (!o.demo) el.appendChild(aircraftLink(x, map.getZoom(), t));
  const out = document.createElement('div'); out.className = 'fr24-out';
  el.appendChild(out);
  const k = keyOf(x);
  const prior = k ? seen.get(k) : undefined;
  if (prior) out.innerHTML = fr24Html(prior, id, t, true);
  else if (o.demo) out.innerHTML = `<p class="muted small">${esc(t('tf.fr24.demo'))}</p>`;
  else if (!k) out.innerHTML = `<p class="muted small">${esc(t('tf.fr24.noId'))}</p>`;
  else {
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm'; btn.type = 'button'; btn.dataset.fr24 = '1';
    btn.textContent = t('tf.fr24.btn', { n: FR24_CREDITS_FULL });
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = t('tf.fr24.note', { n: FR24_CREDITS_FULL, e: FR24_CREDITS_EMPTY });
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = t('tf.fr24.loading');
      const q = fr24Query(x.c, x.r)!;
      const qs = new URLSearchParams({ what: 'fr24', ...(q.callsigns ? { cs: q.callsigns } : {}), ...(q.registrations ? { reg: q.registrations } : {}) });
      let r: Fr24Result;
      try {
        const res = await fetch(`/api/tracks?${qs}`);
        r = res.ok ? ((await res.json()) as Fr24Result) : { configured: true, found: false, flight: null, fetchedAt: null, credits: 0, cached: false, error: `HTTP ${res.status}` };
      } catch (e) {
        r = { configured: true, found: false, flight: null, fetchedAt: null, credits: 0, cached: false, error: e instanceof Error ? e.message : String(e) };
      }
      if (!r.error && r.configured) seen.set(k, r);
      out.innerHTML = fr24Html(r, id, t, false);
      p.update();
    };
    out.append(btn, note);
  }
  const p = L.popup({ className: 'fr24-pop', maxWidth: 280, autoPan: true }).setLatLng([x.lat, x.lon]).setContent(el).openOn(map);
  return p;
}

/** for tests */
export function _resetFr24Card(): void { seen.clear(); }
