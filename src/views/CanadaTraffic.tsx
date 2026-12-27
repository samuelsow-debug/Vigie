import { useEffect, useRef, useState } from 'react';

// Fixed public map bounds only. Never pass the user's airports, token, or map state.
export function canadaUrl(width: number, height: number) {
  // Fit the 90° longitudinal span. The Arctic extends much farther up in Mercator.
  const zoom = Math.max(2, Math.min(4, Math.log2(Math.min(width / 68, height / 102))));
  return `https://adsb.lol/?lat=69&lon=-96.5&zoom=${zoom.toFixed(2)}&hideSidebar&iconScale=0.55&baseMap=osm`;
}

export function CanadaTraffic({ lang, close }: { lang: 'en' | 'fr'; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState('');
  const title = lang === 'fr' ? 'Trafic Canada' : 'Canada traffic';
  useEffect(() => {
    const el = dialog.current!, slot = frame.current!;
    el.showModal();
    setUrl(canadaUrl(slot.clientWidth, slot.clientHeight));
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={title} onCancel={e => { e.preventDefault(); close(); }}
      style={{ margin: 0, padding: 0, width: '100%', height: '100dvh', maxWidth: '100%', maxHeight: '100%', border: 0, background: '#102639', color: '#f2f7ff' }}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-sm" type="button" onClick={close}>← Vigie</button>
          <strong>{title}</strong>
          <a href={url || 'https://adsb.lol/'} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 'auto', color: '#79e1d4' }}>adsb.lol ↗</a>
        </div>
        <div ref={frame} style={{ flex: 1, minHeight: 0 }}>
          {url && <iframe title={title + ' · adsb.lol'} src={url} referrerPolicy="strict-origin-when-cross-origin"
            style={{ width: '100%', height: '100%', border: 0, display: 'block' }} />}
        </div>
      </div>
    </dialog>
  );
}
