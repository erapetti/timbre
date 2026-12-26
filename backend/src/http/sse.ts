import type { StreamEvent } from '../engine.ts';
import { isFinal } from '../machine.ts';
import type { Runtime } from '../runtime.ts';
import { ApiError, log } from '../util.ts';

const PING_MS = 15_000;
/** Streams abiertos por visita. Uno alcanza; el margen es para reconexiones que todavía no se cerraron. */
const MAX_STREAMS = 5;
const open = new Map<string, number>();

/** Foto inicial para quien se conecta sin Last-Event-ID: los mensajes recibidos y el estado actual. */
export async function visitorSnapshot(rt: Runtime, visitId: string, token: string): Promise<{ events: StreamEvent[]; lastSeq: number; final: boolean }> {
  const v = await rt.engine.authVisitor(visitId, token);
  const messages = (await rt.engine.eventsAfter(visitId, 0, null)).filter((e) => e.type === 'message' && e.seq <= v.eventSeq);
  const state = { type: 'visit_state', seq: v.eventSeq, ts: rt.engine.now().toISOString(), ...rt.engine.visitorView(v) };
  return { events: [...messages, state], lastSeq: v.eventSeq, final: isFinal(v.state) };
}

/**
 * Stream de eventos del visitante. El bus solo avisa que hay novedades; los eventos se leen de la
 * base por orden de seq, así que no se pierden ni se desordenan.
 */
export function visitorStream(rt: Runtime, visitId: string, token: string, lastEventId: number | null, signal: AbortSignal): Response {
  const streams = open.get(visitId) ?? 0;
  if (streams >= MAX_STREAMS) throw new ApiError(429, 'too_many_streams', 'Demasiadas conexiones abiertas para esta visita');
  open.set(visitId, streams + 1);
  const enc = new TextEncoder();
  let close = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      let last = lastEventId ?? 0;
      let first = lastEventId === null;
      let closed = false;
      let queue = Promise.resolve();
      const flush = () => {
        queue = queue.then(async () => {
          if (closed) return;
          let events: StreamEvent[];
          let final: boolean;
          if (first) {
            ({ events, final } = await visitorSnapshot(rt, visitId, token));
            first = false;
          } else {
            events = await rt.engine.eventsAfter(visitId, last, null);
            final = events.some((e) => e.type === 'visit_state' && isFinal(e.state as never));
          }
          if (closed) return;
          for (const e of events) {
            last = Math.max(last, e.seq);
            ctrl.enqueue(enc.encode(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
          }
          if (final) close();
        }).catch((err) => {
          log('error', 'Falló el stream del visitante', { visit_id: visitId, err });
          close();
        });
      };
      const onVisit = (id: string) => { if (id === visitId) flush(); };
      const ping = setInterval(() => {
        ctrl.enqueue(enc.encode(': ping\n\n'));
        rt.engine.touchVisitor(visitId).catch((err) => log('warn', 'No se pudo registrar el heartbeat', { visit_id: visitId, err }));
      }, PING_MS);
      close = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        const left = open.get(visitId)! - 1;
        if (left) open.set(visitId, left); else open.delete(visitId);
        rt.engine.bus.off('visit', onVisit);
        signal.removeEventListener('abort', close);
        try { ctrl.close(); } catch { /* el cliente ya lo canceló */ }
      };
      rt.engine.bus.on('visit', onVisit);
      signal.addEventListener('abort', close);
      ctrl.enqueue(enc.encode('retry: 2000\n\n'));
      flush();
    },
    cancel: () => close(),
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}
