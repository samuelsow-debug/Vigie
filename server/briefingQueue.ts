import { handleCallback } from '@vercel/queue';
import type { ScheduleQueueMessage } from '@vercel/schedules';
import { runScheduledBriefing, type BriefingPayload } from './briefingSchedule';

// Vercel makes this consumer private through its Queue trigger. Keep it in a
// dedicated function: the authenticated browser API must retain a public URL.
export const handleBriefingQueue = handleCallback<ScheduleQueueMessage<BriefingPayload>>(runScheduledBriefing, {
  visibilityTimeoutSeconds: 180,
  retry: (_error, metadata) => ({ afterSeconds: Math.min(300, 60 * Math.ceil(metadata.deliveryCount / 2)) }),
});
