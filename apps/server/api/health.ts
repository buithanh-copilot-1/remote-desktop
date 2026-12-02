import type { IncomingMessage, ServerResponse } from 'node:http';

/** GET /api/health: kiểm tra nhanh server và cấu hình (không lộ giá trị bí mật). */
export default function handler(_req: IncomingMessage, res: ServerResponse) {
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      ok: true,
      redis: Boolean(process.env.REDIS_URL),
      turn: Boolean(process.env.CF_TURN_KEY_ID && process.env.CF_TURN_API_TOKEN),
    }),
  );
}
