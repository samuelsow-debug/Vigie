import { handleModel } from '../modelForecast';
import { briefSync } from '../briefSync';
import { handleWx } from '../airfieldWeather';
import { handleBriefingSchedules } from '../briefingSchedule';
import { errorJson } from '../http';

export const GET = (req: Request) => new URL(req.url).searchParams.get('what') === 'briefings'
  ? handleBriefingSchedules(req) : new URL(req.url).searchParams.get('what') === 'model' ? handleModel(req) : handleWx(req);
export const POST = (req: Request) => new URL(req.url).searchParams.get('what') === 'saved-briefing'
  ? briefSync(req) : new URL(req.url).searchParams.get('what') === 'briefings'
  ? handleBriefingSchedules(req) : Promise.resolve(errorJson('Unsupported method', 405));
