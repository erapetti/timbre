/** Un miembro que atiende: habla con el backend como lo haría la app y con el visitante por WebRTC. */
import type { Browser, Page } from '@playwright/test';
import { SEED } from '../../src/seed.ts';
import type { Server } from '../api/server.ts';

export type Who = keyof typeof SEED.members;

export async function act(s: Server, id: string, who: Who, body: object) {
  const r = await s.call('POST', `/api/v1/member/visits/${id}/actions`, { token: SEED.members[who].token, body });
  if (r.status !== 200) throw new Error(`${JSON.stringify(body)}: ${r.status} ${r.text}`);
  return r.json;
}
export async function ack(s: Server, id: string, who: Who, ring: boolean, phase = 1) {
  await s.call('POST', `/api/v1/member/visits/${id}/ack`, {
    token: SEED.members[who].token, body: { phase, presence: ring ? 'home' : 'away', source: 'wifi', will_ring: ring, reason: ring ? 'ringing' : 'away' },
  });
}
export async function nobody(s: Server, id: string) {
  for (const phase of [1, 2]) for (const w of Object.keys(SEED.members) as Who[]) await ack(s, id, w, false, phase);
}

export interface Peer { page: Page; accept(): Promise<void>; hangup(reason?: string): void; stats(): Promise<{ audio: number; video: number }>; sendVideo(): Promise<void>; vanish(): Promise<void>; close(): Promise<void> }

export async function peer(browser: Browser, s: Server, id: string, who: Who, opts: { video?: boolean; relay?: RTCIceServer } = {}): Promise<Peer> {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.goto(`${s.base}/privacy`);
  const ws = await s.socket(SEED.members[who].token);
  const signal = (kind: string, data: unknown) => ws.send({ type: 'signal', visit_id: id, kind, data });
  await page.exposeFunction('signalOut', signal);
  await page.exposeFunction('connected', () => ws.send({ type: 'call_connected', visit_id: id }));
  let done = 0;
  let stopped = false;
  return {
    page,
    async accept() {
      const { ice_servers } = await act(s, id, who, { type: 'accept_call', with_video: !!opts.video });
      await page.evaluate(async ({ ice, video, relay }) => {
        const w = window as any;
        w.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
        const pc = w.pc = new RTCPeerConnection({ iceServers: relay ? [relay] : ice, iceTransportPolicy: relay ? 'relay' : 'all' });
        w.stream.getTracks().forEach((t: MediaStreamTrack) => pc.addTrack(t, w.stream));
        pc.onicecandidate = (e) => { if (e.candidate) w.signalOut('ice', e.candidate.toJSON()); };
        pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'connected') w.connected(); };
        pc.onnegotiationneeded = async () => {
          if (!pc.remoteDescription) return; // la primera oferta es del visitante
          await pc.setLocalDescription(await pc.createOffer());
          w.signalOut('offer', pc.localDescription);
        };
        w.onSignal = async (kind: string, data: any) => {
          if (kind === 'ice') return pc.addIceCandidate(data);
          await pc.setRemoteDescription(data);
          if (kind !== 'offer') return;
          await pc.setLocalDescription(await pc.createAnswer());
          w.signalOut('answer', pc.localDescription);
        };
      }, { ice: ice_servers, video: !!opts.video, relay: opts.relay });
      void (async () => {
        while (!stopped) {
          for (; done < ws.inbox.all.length; done++) {
            const e = ws.inbox.all[done];
            if (e.type === 'signal' && e.kind !== 'bye') await page.evaluate(([k, d]) => (window as any).onSignal(k, d), [e.kind, e.data]).catch(() => {});
          }
          await new Promise((r) => setTimeout(r, 20));
        }
      })();
    },
    hangup: (reason = 'hangup') => signal('bye', { reason }),
    stats: () => page.evaluate(async () => {
      const out = { audio: 0, video: 0 };
      (await (window as any).pc.getStats()).forEach((r: any) => { if (r.type === 'inbound-rtp') out[r.kind as 'audio' | 'video'] += r.kind === 'video' ? r.framesDecoded ?? 0 : r.packetsReceived; });
      return out;
    }),
    sendVideo: () => page.evaluate(async () => {
      const w = window as any;
      const v = await navigator.mediaDevices.getUserMedia({ video: true });
      w.pc.addTrack(v.getVideoTracks()[0], w.stream);
    }),
    vanish: () => page.evaluate(() => (window as any).pc.close()),
    async close() { stopped = true; ws.close(); await context.close(); },
  };
}
