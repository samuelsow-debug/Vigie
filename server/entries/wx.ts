import { handleWx } from '../previewWeather';
export const GET = (req: Request) => handleWx(req);
