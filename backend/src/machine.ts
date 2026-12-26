/**
 * Máquina de estados de la visita (SPECS 7). Es una función pura: recibe el estado y un
 * evento y devuelve qué cambia y qué hay que avisar. La persistencia está en engine.ts.
 */
import { ApiError } from './util.ts';

export type VisitState =
  | 'RINGING_P1' | 'RINGING_P2' | 'GOING' | 'CALL_REQUESTED' | 'CALL_CONNECTING' | 'IN_CALL'
  | 'ENDED' | 'EXPIRED' | 'CANCELLED';
export type Media = 'audio' | 'video';
export type JobKind =
  | 'phase1_timeout' | 'ack_window' | 'visit_timeout' | 'owner_exclusive' | 'going_max'
  | 'call_connect_timeout' | 'call_max';
/** Aviso puntual para el visitante, que la página traduce a un texto. */
export type Notice = 'going_no_call' | 'arriving' | 'contacting_owner' | 'call_retrying' | 'call_failed';

export interface Visit {
  id: string;
  householdId: string;
  createdAt: Date;
  endedAt: Date | null;
  state: VisitState;
  endReason: string | null;
  phase: 1 | 2;
  quiet: boolean;
  ownerMemberId: string | null;
  /** Quien había dicho "Voy" antes de que el visitante pidiera la llamada. */
  priorOwnerMemberId: string | null;
  callMedia: Media | null;
  callRequestedAt: Date | null;
  /** Durante 20 s la llamada se le ofrece solo a priorOwnerMemberId (7.3-a). */
  callExclusive: boolean;
  callRetries: number;
  callConnectingAt: Date | null;
  callStartedAt: Date | null;
  callDurationS: number | null;
  goingSince: Date | null;
  ringAgainAt: Date | null;
  phaseStartedAt: Date;
  deadlineAt: Date;
  notice: Notice | null;
  version: number;
  eventSeq: number;
  handledAction: 'going' | 'voice' | 'video' | 'message' | null;
  testMemberId: string | null;
}

export interface Settings {
  phase1TimeoutS: number;
  ackWindowS: number;
  visitTimeoutS: number;
  allowCalls: boolean;
  allowVideo: boolean;
  callMaxS: number;
}

export interface Ack { deviceId: string; memberId: string; phase: number; willRing: boolean }

export interface Ctx {
  visit: Visit;
  settings: Settings;
  acks: Ack[];
  /** Dispositivos a los que se les mandó el push y de los que se espera un ack. */
  expectedDevices: string[];
  now: Date;
}

export type MessageEffect = 'none' | 'going' | 'leave_message' | 'finish';
export type VisitEvent =
  | { type: 'evaluate' }
  | { type: 'timer'; kind: JobKind }
  | { type: 'request_call'; media: Media }
  | { type: 'cancel' }
  | { type: 'visitor_gone' }
  | { type: 'ring_again' }
  | { type: 'hangup'; by: 'visitor' | 'member'; memberId?: string; lost?: boolean }
  | { type: 'call_connected'; memberId?: string }
  | { type: 'going'; memberId: string }
  | { type: 'accept_call'; memberId: string; withVideo: boolean }
  | { type: 'decline_call'; memberId: string }
  | { type: 'pass'; memberId: string }
  | { type: 'message'; memberId: string; text: string; effect: MessageEffect }
  | { type: 'done'; memberId: string };

/** Destinatarios entre los miembros; sin restricciones son todos. */
export interface Target { only?: string; except?: string }
export type PushKind =
  | 'ring' | 'call_request' | 'stop_ringing' | 'call_cancelled' | 'ring_again' | 'missed'
  | 'visitor_message' | 'admin_alert';
export interface PushEffect { kind: PushKind; to: Target; high: boolean }
export interface StreamEffect {
  audience: 'visitor' | 'member';
  to: Target;
  type: 'message' | 'call_accepted' | 'signal' | 'stop_ringing' | 'ring_again';
  data: Record<string, unknown>;
}
export interface Outcome {
  patch: Partial<Visit>;
  /** Eventos que van antes del visit_state (el mensaje se ve antes que el final, CU-03). */
  before: StreamEffect[];
  after: StreamEffect[];
  pushes: PushEffect[];
}

export const EXCLUSIVE_S = 20;
export const CONNECT_S = 20;
export const GOING_MAX_S = 300;
export const RING_AGAIN_S = 60;
export const MAX_CALL_RETRIES = 2;

const FINAL: readonly VisitState[] = ['ENDED', 'EXPIRED', 'CANCELLED'];
export const isFinal = (s: VisitState): boolean => FINAL.includes(s);
const isRinging = (s: VisitState): boolean => s === 'RINGING_P1' || s === 'RINGING_P2';
const plus = (d: Date, s: number): Date => new Date(d.getTime() + s * 1000);

/** Quién es responsable de la visita ahora, contando la ventana exclusiva de la llamada. */
export const responsible = (v: Visit): string | null => v.ownerMemberId ?? (v.callExclusive ? v.priorOwnerMemberId : null);

/** Timers vigentes según el estado. Se reprograman todos en cada transición. */
export function timersFor(v: Visit, s: Settings): { kind: JobKind; dueAt: Date }[] {
  const ackWindow = { kind: 'ack_window' as const, dueAt: plus(v.phaseStartedAt, s.ackWindowS) };
  const phase1 = { kind: 'phase1_timeout' as const, dueAt: plus(v.phaseStartedAt, s.phase1TimeoutS) };
  const visit = { kind: 'visit_timeout' as const, dueAt: v.deadlineAt };
  switch (v.state) {
    case 'RINGING_P1': return [ackWindow, phase1, visit];
    case 'RINGING_P2': return [ackWindow, visit];
    case 'CALL_REQUESTED':
      if (v.callExclusive) return [{ kind: 'owner_exclusive', dueAt: plus(v.callRequestedAt!, EXCLUSIVE_S) }, visit];
      return v.phase === 1 ? [ackWindow, phase1, visit] : [ackWindow, visit];
    case 'CALL_CONNECTING': return [{ kind: 'call_connect_timeout', dueAt: plus(v.callConnectingAt!, CONNECT_S) }];
    case 'IN_CALL': return [{ kind: 'call_max', dueAt: plus(v.callStartedAt!, s.callMaxS) }];
    case 'GOING': return [{ kind: 'going_max', dueAt: plus(v.goingSince!, GOING_MAX_S) }];
    default: return [];
  }
}

export function transition(ctx: Ctx, ev: VisitEvent): Outcome {
  const { visit: v, settings, now } = ctx;
  const out: Outcome = { patch: {}, before: [], after: [], pushes: [] };

  const set = (patch: Partial<Visit>) => Object.assign(out.patch, patch);
  const move = (state: VisitState, patch: Partial<Visit> = {}) =>
    set({ state, notice: null, ...(isFinal(state) ? { endedAt: now } : {}), ...patch });
  const push = (kind: PushKind, to: Target = {}, high = true) => out.pushes.push({ kind, to, high });
  const stopRinging = (to: Target = {}, reason: string) =>
    out.after.push({ audience: 'member', to, type: 'stop_ringing', data: { reason } });

  const invalid = () => new ApiError(409, isFinal(v.state) ? 'visit_ended' : 'invalid_state', 'La visita no admite esa acción en su estado actual', { state: v.state });
  const assertNotTaken = (memberId: string) => {
    const owner = responsible(v);
    if (owner && owner !== memberId) throw new ApiError(409, 'already_taken', 'Otro miembro ya se hizo cargo', { owner_member_id: owner });
  };
  const assertOwner = (memberId?: string) => {
    if (v.ownerMemberId !== memberId) throw new ApiError(403, 'not_owner', 'Solo puede hacerlo quien atiende la visita');
  };

  const expire = (endReason: 'timeout' | 'nobody_available') => {
    move('EXPIRED', { endReason, callExclusive: false });
    stopRinging({}, 'expired');
    push('missed');
  };
  const escalate = () => {
    const calling = v.state === 'CALL_REQUESTED';
    if (calling) set({ phase: 2, phaseStartedAt: now });
    else move('RINGING_P2', { phase: 2, phaseStartedAt: now });
    push(calling ? 'call_request' : 'ring');
  };
  /** Regla única de escalamiento (8.2.5): ¿ningún dispositivo va a sonar en esta fase? */
  const evaluate = () => {
    if (!isRinging(v.state) && !(v.state === 'CALL_REQUESTED' && !v.callExclusive)) return;
    const acks = ctx.acks.filter((a) => a.phase === v.phase);
    if (acks.some((a) => a.willRing)) return;
    const windowOver = now >= plus(v.phaseStartedAt, settings.ackWindowS);
    const acked = new Set(acks.map((a) => a.deviceId));
    if (!windowOver && !ctx.expectedDevices.every((d) => acked.has(d))) return;
    if (v.phase === 1) escalate();
    else expire('nobody_available');
  };
  const going = (memberId: string) => {
    if (isFinal(v.state)) throw invalid();
    assertNotTaken(memberId);
    if (v.state === 'GOING') return;
    if (!isRinging(v.state) && v.state !== 'CALL_REQUESTED') throw invalid();
    const calling = v.state === 'CALL_REQUESTED';
    const returning = calling && v.priorOwnerMemberId === memberId;
    move('GOING', {
      ownerMemberId: memberId, priorOwnerMemberId: null, callExclusive: false, callMedia: null,
      goingSince: now, handledAction: 'going',
      notice: returning ? 'arriving' : calling ? 'going_no_call' : null,
    });
    stopRinging({ except: memberId }, 'going');
    push(calling ? 'call_cancelled' : 'stop_ringing', { except: memberId });
  };
  const endCall = (endReason: string, from: 'visitor' | 'member' | 'system') => {
    move('ENDED', {
      endReason,
      callDurationS: v.callStartedAt ? Math.round((now.getTime() - v.callStartedAt.getTime()) / 1000) : null,
    });
    const bye = { kind: 'bye', data: { reason: endReason } };
    if (from !== 'visitor') out.after.push({ audience: 'visitor', to: {}, type: 'signal', data: bye });
    if (from !== 'member') out.after.push({ audience: 'member', to: { only: v.ownerMemberId! }, type: 'signal', data: bye });
  };
  const inCall = v.state === 'CALL_CONNECTING' || v.state === 'IN_CALL';

  switch (ev.type) {
    case 'evaluate':
      evaluate();
      break;

    case 'timer':
      switch (ev.kind) {
        case 'ack_window':
          evaluate();
          break;
        case 'phase1_timeout':
          if (v.phase === 1 && (v.state === 'RINGING_P1' || (v.state === 'CALL_REQUESTED' && !v.callExclusive))) escalate();
          break;
        case 'visit_timeout':
          if (isRinging(v.state) || v.state === 'CALL_REQUESTED') expire('timeout');
          break;
        case 'owner_exclusive':
          if (v.state !== 'CALL_REQUESTED' || !v.callExclusive) break;
          set({ callExclusive: false, phaseStartedAt: now, notice: null });
          push('call_request', { except: v.priorOwnerMemberId! });
          break;
        case 'going_max':
          if (v.state === 'GOING') move('ENDED', { endReason: 'going_timeout' });
          break;
        case 'call_connect_timeout': {
          if (v.state !== 'CALL_CONNECTING') break;
          const reset = { ownerMemberId: null, callConnectingAt: null, phaseStartedAt: now, deadlineAt: plus(now, settings.visitTimeoutS) };
          if (v.callRetries < MAX_CALL_RETRIES) {
            move('CALL_REQUESTED', { ...reset, callRetries: v.callRetries + 1, callRequestedAt: now, notice: 'call_retrying' });
            push('call_request', v.callExclusive ? { only: v.priorOwnerMemberId! } : {});
          } else if (v.priorOwnerMemberId) {
            move('GOING', { ...reset, ownerMemberId: v.priorOwnerMemberId, priorOwnerMemberId: null, callExclusive: false, callMedia: null, goingSince: now, notice: 'call_failed' });
            push('call_cancelled');
          } else {
            move('RINGING_P2', { ...reset, phase: 2, callMedia: null, notice: 'call_failed' });
            push('ring');
          }
          break;
        }
        case 'call_max':
          if (v.state === 'IN_CALL') endCall('max_duration', 'system');
          break;
      }
      break;

    case 'request_call': {
      if (!settings.allowCalls || (ev.media === 'video' && !settings.allowVideo)) {
        throw new ApiError(403, 'call_not_allowed', 'La casa no acepta ese tipo de llamada');
      }
      if (v.state === 'CALL_REQUESTED' && v.callMedia === ev.media) break;
      const base = { callMedia: ev.media, callRequestedAt: now, callRetries: 0, phaseStartedAt: now };
      if (isRinging(v.state)) {
        move('CALL_REQUESTED', { ...base, callExclusive: false });
        push('call_request');
      } else if (v.state === 'GOING') {
        move('CALL_REQUESTED', {
          ...base, callExclusive: true, priorOwnerMemberId: v.ownerMemberId, ownerMemberId: null,
          deadlineAt: plus(now, settings.visitTimeoutS), notice: 'contacting_owner',
        });
        push('call_request', { only: v.ownerMemberId! });
      } else throw invalid();
      break;
    }

    case 'cancel':
    case 'visitor_gone':
      if (isFinal(v.state)) {
        if (ev.type === 'cancel' && v.state !== 'CANCELLED') throw invalid();
        break;
      }
      if (v.state === 'IN_CALL') {
        endCall(ev.type === 'cancel' ? 'visitor_hangup' : 'connection_lost', 'visitor');
        break;
      }
      move('CANCELLED', { endReason: ev.type === 'cancel' ? 'cancelled_by_visitor' : 'visitor_gone', callExclusive: false });
      stopRinging({}, 'cancelled');
      push('stop_ringing');
      break;

    case 'ring_again': {
      if (v.state !== 'GOING') throw invalid();
      const allowedAt = plus(v.ringAgainAt ?? v.goingSince!, RING_AGAIN_S);
      if (now < allowedAt) {
        throw new ApiError(409, 'too_soon', 'Todavía no se puede volver a timbrar', { retry_after_s: Math.ceil((allowedAt.getTime() - now.getTime()) / 1000) });
      }
      set({ ringAgainAt: now });
      out.after.push({ audience: 'member', to: { only: v.ownerMemberId! }, type: 'ring_again', data: {} });
      push('ring_again', { only: v.ownerMemberId! });
      break;
    }

    case 'hangup':
      if (ev.by === 'member') {
        if (!inCall) throw invalid();
        assertOwner(ev.memberId);
      }
      if (inCall) endCall(ev.lost ? 'connection_lost' : `${ev.by}_hangup`, ev.by);
      else if (v.state === 'CALL_REQUESTED') {
        // El visitante se arrepiente de la llamada, pero sigue en la puerta.
        const base = { callMedia: null, callExclusive: false, priorOwnerMemberId: null };
        if (v.priorOwnerMemberId) {
          move('GOING', { ...base, ownerMemberId: v.priorOwnerMemberId });
          push('call_cancelled', v.callExclusive ? { only: v.priorOwnerMemberId } : {});
        } else {
          move(v.phase === 1 ? 'RINGING_P1' : 'RINGING_P2', { ...base, phaseStartedAt: now });
          push('ring');
        }
      } else throw invalid();
      break;

    case 'call_connected':
      if (ev.memberId) assertOwner(ev.memberId);
      if (v.state === 'IN_CALL') break;
      if (v.state !== 'CALL_CONNECTING') throw invalid();
      move('IN_CALL', { callStartedAt: now, handledAction: v.callMedia === 'video' ? 'video' : 'voice' });
      break;

    case 'going':
      going(ev.memberId);
      break;

    case 'accept_call':
      if (isFinal(v.state)) throw invalid();
      assertNotTaken(ev.memberId);
      if (inCall) break; // reintento del mismo miembro
      if (v.state !== 'CALL_REQUESTED') throw invalid();
      move('CALL_CONNECTING', { ownerMemberId: ev.memberId, callConnectingAt: now });
      for (const to of [{ audience: 'visitor' as const, to: {} }, { audience: 'member' as const, to: { only: ev.memberId } }]) {
        out.after.push({ ...to, type: 'call_accepted', data: { media: v.callMedia, with_video: v.callMedia === 'video' && ev.withVideo } });
      }
      stopRinging({ except: ev.memberId }, 'call_answered');
      push('call_cancelled', { except: ev.memberId });
      break;

    case 'decline_call':
    case 'pass':
      if (!isRinging(v.state) && v.state !== 'CALL_REQUESTED') throw invalid();
      if (ev.type === 'decline_call' && v.state !== 'CALL_REQUESTED') throw invalid();
      if (v.priorOwnerMemberId === ev.memberId) going(ev.memberId);
      else evaluate(); // el motor ya guardó su ack con will_ring = false
      break;

    case 'message': {
      if (isFinal(v.state)) throw invalid();
      if (ev.effect !== 'none') assertNotTaken(ev.memberId);
      out.before.push({ audience: 'visitor', to: {}, type: 'message', data: { from: 'household', text: ev.text } });
      out.before.push({ audience: 'member', to: {}, type: 'message', data: { from: 'member', member_id: ev.memberId, text: ev.text } });
      if (ev.effect === 'going') going(ev.memberId);
      if (ev.effect === 'leave_message') {
        if (inCall) throw invalid();
        move('EXPIRED', { endReason: 'declined_by_member', handledAction: 'message', callExclusive: false });
        stopRinging({ except: ev.memberId }, 'declined');
        push('stop_ringing', { except: ev.memberId });
      }
      if (ev.effect === 'finish') {
        if (inCall) endCall('finished_by_member', 'member');
        else move('ENDED', { endReason: 'finished_by_member', callExclusive: false });
        set(inCall ? {} : { ownerMemberId: ev.memberId, handledAction: 'message' });
        stopRinging({ except: ev.memberId }, 'finished');
        push('stop_ringing', { except: ev.memberId });
      }
      break;
    }

    case 'done':
      if (isFinal(v.state)) throw invalid();
      assertOwner(ev.memberId);
      if (inCall) endCall('member_hangup', 'member');
      else move('ENDED', { endReason: 'done' });
      break;
  }
  return out;
}
