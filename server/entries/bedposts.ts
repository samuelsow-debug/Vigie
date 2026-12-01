import { handleBedposts } from '../handlers';
export const GET = (req: Request) => handleBedposts(req);
