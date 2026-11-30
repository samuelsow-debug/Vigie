import { handleAuthRoute } from '../handlers';
export const GET = (req: Request) => handleAuthRoute(req);
export const POST = (req: Request) => handleAuthRoute(req);
