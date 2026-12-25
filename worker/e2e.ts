/**
 * Entry point for the browser tests only (npm run e2e); wrangler.toml deploys src/index.ts.
 * The real Worker, except that every request looks like it comes from a new address:
 * all test browsers share one, and would hit the per-address limits within a minute.
 */
import worker, { RoomDO, type Env } from './src/index';

export { RoomDO };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const headers = new Headers(req.headers);
    headers.set('cf-connecting-ip', crypto.randomUUID());
    return worker.fetch(new Request(req, { headers }), env);
  },
} satisfies ExportedHandler<Env>;
