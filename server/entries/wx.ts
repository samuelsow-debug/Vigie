import { handleWx } from '../airfieldWeather';
export const GET = (req: Request) => handleWx(req);
