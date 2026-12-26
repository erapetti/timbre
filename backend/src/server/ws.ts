import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Runtime } from '../runtime.ts';
import { WsClientMessage } from '../schemas.ts';
import { ApiError, log } from '../util.ts';

const PING_MS = 30_000;

/** Canal de la app (/ws/member): estado de las visitas y señalización WebRTC. */
export function memberSocket(rt: Runtime) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
    try {
      const { member } = await rt.home.authDevice(token);
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, member.id));
    } catch (err) {
      const unauthorized = err instanceof ApiError;
      if (!unauthorized) log('error', 'Falló el upgrade de WebSocket', { err });
      socket.end(`HTTP/1.1 ${unauthorized ? '401 Unauthorized' : '500 Internal Server Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  }

  function connect(ws: WebSocket, memberId: string): void {
    /** Último seq enviado por visita. */
    const sent = new Map<string, number>();
    let queue = Promise.resolve();
    let alive = true;
    const send = (o: object) => ws.send(JSON.stringify(o));
    // Todo pasa por una cola: los eventos de una visita salen en orden y sin repetirse.
    const enqueue = (fn: () => Promise<void>) => {
      queue = queue.then(fn).catch((err) => {
        log('error', 'Falló el canal de un miembro', { err });
        ws.close(1011);
      });
    };
    const flush = async (visitId: string) => {
      for (const e of await rt.engine.eventsAfter(visitId, sent.get(visitId) ?? 0, memberId)) {
        send(e);
        sent.set(visitId, e.seq);
      }
    };
    const onVisit = (id: string) => enqueue(() => flush(id));
    const onRevoked = (id: string) => { if (id === memberId) ws.close(4401, 'revoked'); };
    rt.engine.bus.on('visit', onVisit);
    rt.engine.bus.on('member_revoked', onRevoked);

    enqueue(async () => {
      for (const id of await rt.engine.activeVisitIds(memberId)) {
        const { view, seq } = await rt.engine.memberSnapshot(id, memberId);
        send({ type: 'visit_state', seq, ts: rt.engine.now().toISOString(), ...view });
        sent.set(id, seq);
      }
    });

    ws.on('pong', () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, PING_MS);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(ping);
      rt.engine.bus.off('visit', onVisit);
      rt.engine.bus.off('member_revoked', onRevoked);
    });

    ws.on('message', (raw) => {
      enqueue(async () => {
        let visitId: string | undefined;
        try {
          const parsed = WsClientMessage.safeParse(JSON.parse(raw.toString()));
          if (!parsed.success) throw new ApiError(422, 'invalid_body', 'Mensaje inválido');
          const m = parsed.data;
          if (m.type === 'ping') return send({ type: 'pong' });
          visitId = m.visit_id;
          if (m.type === 'subscribe') {
            await rt.engine.memberSnapshot(m.visit_id, memberId); // valida que exista y sea visible
            sent.set(m.visit_id, m.last_event_id);
            await flush(m.visit_id);
          } else if (m.type === 'signal') await rt.engine.signal(m.visit_id, { memberId }, m.kind, m.data);
          else await rt.engine.apply(m.visit_id, { type: 'call_connected', memberId }, `member:${memberId}`);
        } catch (err) {
          const e = err instanceof ApiError ? err : err instanceof SyntaxError ? new ApiError(400, 'invalid_json', 'JSON inválido') : null;
          if (!e) throw err;
          send({ type: 'error', visit_id: visitId, code: e.code, message: e.message });
        }
      });
    });
  }

  const close = () => {
    for (const c of wss.clients) c.close(1001);
    wss.close();
  };
  return { upgrade, close };
}
