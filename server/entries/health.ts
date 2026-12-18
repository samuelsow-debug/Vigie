import { handleHealth, handleWmsTimes } from '../handlers';
import { readArchive } from '../archiveStore';
export const GET = (req: Request) => {
  const what=new URL(req.url).searchParams.get('what');
  if(what==='archive') return readArchive(req);
  if(what==='wms-times') return handleWmsTimes(req);
  return handleHealth(req);
};
export { POST } from '../shiftRelay';
