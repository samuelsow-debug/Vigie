import { json } from './http';
import { handleTracks as standardTracks } from './handlers';

export function handleTracks(req: Request) {
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, { status: 405 });
  return standardTracks(req);
}
