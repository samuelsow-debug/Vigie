import { maxOcrBytes } from '../shared/cptFields';

// Rasterise locally. Only the visible pixels go to OCR, never EXIF, filenames or the original file.
export async function prepareScreenshot(image: HTMLImageElement, signal: AbortSignal) {
  const canvas = document.createElement('canvas');
  const w = image.naturalWidth, h = image.naturalHeight;
  if (!w || !h || w*h > 64_000_000) throw Error('size');
  let ratio = Math.min(1, 3072/Math.max(w,h), Math.sqrt(7_000_000/(w*h)));
  const encode = (type:string) => new Promise<Blob | null>(resolve=>canvas.toBlob(resolve,type,.92));
  try {
    // Leave room for base64 and the JSON envelope under the function request limit.
    for (let pass=0; pass<5; pass++) {
      signal.throwIfAborted();
      canvas.width = Math.max(1, Math.round(w*ratio));
      canvas.height = Math.max(1, Math.round(h*ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      let blob = pass === 0 ? await encode('image/png') : null;
      if (!blob || blob.size > maxOcrBytes) blob = await encode('image/jpeg');
      if (!blob || !blob.size) break;
      if (blob.size <= maxOcrBytes) {
        const url = await new Promise<string>((resolve,reject)=>{
          const reader = new FileReader();
          reader.onload = ()=>resolve(String(reader.result));
          reader.onerror = ()=>reject(reader.error);
          reader.readAsDataURL(blob);
        });
        return {mediaType:blob.type, image:url.slice(url.indexOf(',')+1)};
      }
      ratio *= Math.min(.85, .95*Math.sqrt(maxOcrBytes/blob.size));
    }
    throw Error('size');
  } finally {
    canvas.width = canvas.height = 0;
  }
}
