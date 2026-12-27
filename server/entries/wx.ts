import { handleFronts } from '../fronts';
import { handleModel } from '../modelForecast';
import { briefSync } from '../briefSync';
import { handleWx } from '../airfieldWeather';
import { handleBriefingSchedules } from '../briefingSchedule';
import { errorJson } from '../http';

export const GET = (req: Request) => {
  switch (new URL(req.url).searchParams.get('what')) {
    case 'fronts': return handleFronts(req);
    case 'briefings': return handleBriefingSchedules(req);
    case 'model': return handleModel(req);
    default: return handleWx(req);
  }
};
export const POST = (req: Request) => new URL(req.url).searchParams.get('what') === 'saved-briefing'
  ? briefSync(req) : new URL(req.url).searchParams.get('what') === 'briefings'
  ? handleBriefingSchedules(req) : Promise.resolve(errorJson('Unsupported method', 405));
