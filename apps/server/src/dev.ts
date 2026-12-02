/** Chạy signaling server trên máy: npm run dev:server  ->  ws://localhost:8787 */
import { createSignalingServer } from './signaling';

const port = Number(process.env.PORT ?? 8787);
createSignalingServer().listen(port, () => {
  console.log(`[remotedesk] signaling đang chạy tại ws://localhost:${port}`);
});
