import { useLayoutEffect, useState } from 'react';
import { useT } from '../i18n';

const preference = 'vigie.airsit.opacity.v1';
function initial() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (Number.isInteger(value) && value >= 15 && value <= 95) return value;
  } catch { /* The overlay is also usable without storage. */ }
  return 68;
}

// Opacity affects rendering only. Keep the drift and freshness checks running
// when comparing against the background so a failed layer cannot be unhidden.
export function AirSitContrast({onLevel}:{onLevel:(level:number)=>void}) {
  const t=useT();
  const [value,setValue]=useState(initial);
  const [background,compare]=useState(false);
  useLayoutEffect(()=>onLevel(background?0:value),[background,value,onLevel]);
  return <div className="as-contrast">
    <label>{t('map.opacity')}
      <input type="range" min={15} max={95} value={value} aria-valuetext={value+'%'} onChange={e=>{
        const next=Number(e.target.value);
        setValue(next);compare(false);
        try {localStorage.setItem(preference,String(next));} catch { /* session only */ }
      }}/>
    </label>
    <button type="button" className="btn btn-sm" aria-pressed={background} onClick={()=>compare(!background)}>
      {t(background?'image.restore':'image.background')}
    </button>
  </div>;
}
