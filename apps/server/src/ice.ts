import type { IceServerConfig } from '@remotedesk/protocol';

const FALLBACK: IceServerConfig[] = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

/** Credential TURN có hạn 24 giờ; cache 12 giờ trong mỗi instance để đỡ gọi API. */
const TTL_SEC = 24 * 60 * 60;
const CACHE_MS = 12 * 60 * 60 * 1000;

let cache: { servers: IceServerConfig[]; expires: number } | null = null;

/**
 * Lấy ICE server từ Cloudflare Realtime TURN:
 * POST https://rtc.live.cloudflare.com/v1/turn/keys/<KEY_ID>/credentials/generate-ice-servers
 * Không cấu hình thì chỉ trả STUN.
 */
export async function getIceServers(): Promise<IceServerConfig[]> {
  const keyId = process.env.CF_TURN_KEY_ID;
  const token = process.env.CF_TURN_API_TOKEN;
  if (!keyId || !token) return FALLBACK;
  if (cache && cache.expires > Date.now()) return cache.servers;

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ttl: TTL_SEC }),
      },
    );
    if (!res.ok) throw new Error(`Cloudflare TURN trả về ${res.status}`);
    const body = (await res.json()) as { iceServers: IceServerConfig[] };
    // Bỏ các URL cổng 53: trình duyệt hay bị timeout với cổng này.
    const servers = body.iceServers.map((s) => ({
      ...s,
      urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)),
    }));
    cache = { servers, expires: Date.now() + CACHE_MS };
    return servers;
  } catch (err) {
    console.error('[remotedesk] Không lấy được TURN credential:', err);
    return FALLBACK;
  }
}
