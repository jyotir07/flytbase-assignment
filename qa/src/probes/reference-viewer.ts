/**
 * Reference viewer: plays drone streams straight from the video server over WHEP, in a bare page with no map
 * and no product code. Its frames are the reference fingerprints the product's video is compared against.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';

const html = (whepBase: string, ids: string[]) => `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
${ids.map((id) => `<video id="ref-${id}" muted autoplay playsinline width="320" height="180"></video>`).join('')}
<script>
const RETRY_MS = 1500, STALL_MS = 4000;
async function play(id) {
  const video = document.getElementById('ref-' + id);
  let pc = null, lastTime = -1, lastProgress = Date.now();
  const restart = () => { try { pc && pc.close(); } catch {} pc = null; setTimeout(connect, RETRY_MS); };
  async function connect() {
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.ontrack = (e) => { video.srcObject = e.streams[0] || new MediaStream([e.track]); video.play().catch(() => {}); };
      pc.onconnectionstatechange = () => { if (pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState)) restart(); };
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((r) => { if (pc.iceGatheringState === 'complete') return r(); const t = setTimeout(r, 3000); pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && (clearTimeout(t), r())); });
      const res = await fetch('${whepBase}/' + id + '/whep', { method: 'POST', headers: { 'content-type': 'application/sdp' }, body: pc.localDescription.sdp });
      if (!res.ok) throw new Error('WHEP ' + res.status);
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    } catch { restart(); }
  }
  setInterval(() => { if (video.currentTime !== lastTime) { lastTime = video.currentTime; lastProgress = Date.now(); } else if (pc && Date.now() - lastProgress > STALL_MS) { lastProgress = Date.now(); restart(); } }, 1000);
  connect();
}
${JSON.stringify(ids)}.forEach(play);
</script></body>`;

/**
 * Served by a real local HTTP server so the page is a genuine localhost origin: a setContent page has origin "null"
 * (rejected by the video server's CORS), and an intercepted URL has no address space, so Chrome's Local Network
 * Access rules deny it loopback access.
 */
export async function openReferenceViewer(context: BrowserContext, whepBase: string, ids: string[]): Promise<{ page: Page; close: () => Promise<void> }> {
  const body = html(whepBase, ids);
  const server: Server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(body));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const page = await context.newPage();
  await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
  return { page, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export const referenceTargets = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, `#ref-${id}`]));
