import { handleHealth } from '../handlers';
export const GET = (req: Request) => handleHealth(req);
