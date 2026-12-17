// Prints the demonstration feeds (weather, ATIS, NOTAM, demand) as JSON, for browser tests that answer /api/* themselves.
// Usage: npx tsx e2e/feed_fixture.ts CYUL,CYYZ
import { demoFeed } from '../src/fixtures';

(async () => {
  const ids = (process.argv[2] ?? 'CYUL,CYYZ').split(',');
  const out = { wx: await demoFeed('wx', { ids }), atis: await demoFeed('atis', { ids }), notam: await demoFeed('notam', { ids }), demand: await demoFeed('demand', { ids }) };
  process.stdout.write(JSON.stringify(out));
})();
