import { json } from './http';
import { handleTracks as standardTracks } from './handlers';
import { adsbx } from './adsbx';

export function handleTracks(req: Request) {
  if (new URL(req.url).searchParams.get('what') === 'adsbx') return adsbx(req);
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, { status: 405 });
  return standardTracks(req);
}
