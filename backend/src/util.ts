import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { isIPv6 } from 'node:net';

/** Error de negocio con respuesta HTTP asociada. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest();
/** Compara secretos sin revelar por tiempo cuánto coincide. */
export const sameSecret = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));
export const newToken = (bytes: number): string => randomBytes(bytes).toString('base64url');

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // sin 0/O ni 1/I
export const newInviteCode = (): string => Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

/** Expande una IPv6 y devuelve su prefijo /64: un mismo cliente rota los 64 bits bajos. */
function ipv6Prefix(ip: string): string {
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':');
}

/** Lo que identifica a un cliente para los límites: la IPv4 o el prefijo /64. */
export function ipKey(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  return v4 ?? (isIPv6(ip) ? ipv6Prefix(ip) : ip);
}
export const hashIp = (ip: string, secret: string): Buffer => createHmac('sha256', secret).update(ipKey(ip)).digest();

export interface IceServer { urls: string[]; username?: string; credential?: string }

/** Credenciales efímeras de coturn (use-auth-secret). */
export function iceServers(turn: { secret: string; host: string; ttlS: number }, visitId: string, now: Date): IceServer[] {
  const username = `${Math.floor(now.getTime() / 1000) + turn.ttlS}:${visitId}`;
  const credential = createHmac('sha1', turn.secret).update(username).digest('base64');
  return [
    { urls: [`stun:${turn.host}:3478`] },
    {
      urls: [`turn:${turn.host}:3478?transport=udp`, `turn:${turn.host}:3478?transport=tcp`, `turns:${turn.host}:5349?transport=tcp`],
      username,
      credential,
    },
  ];
}

export type LogFields = Record<string, unknown>;
export const log = (level: 'info' | 'warn' | 'error', msg: string, fields: LogFields = {}): void => {
  if (process.env.TIMBRE_LOG === 'off') return;
  const { err, ...rest } = fields;
  const error = err instanceof Error ? { error: err.message, stack: err.stack } : err ? { error: String(err) } : {};
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...rest, ...error })}\n`);
};

/** Ventana fija en memoria: alcanza porque hay una sola instancia del backend. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  /** Registra un intento; false si se superó el límite. */
  take(key: string, now = Date.now()): boolean {
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return this.max >= 1;
    }
    return ++h.n <= this.max;
  }
}

/** Balde de fichas en memoria: admite ráfagas de `burst` y después `perSecond` sostenido. */
export class TokenBucket {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private lastSweep = 0;
  private readonly perSecond: number;
  private readonly burst: number;
  constructor(perSecond: number, burst: number) {
    this.perSecond = perSecond;
    this.burst = burst;
  }
  take(key: string, now = Date.now()): boolean {
    const refillMs = (this.burst / this.perSecond) * 1000;
    if (now - this.lastSweep > refillMs) {
      this.lastSweep = now;
      for (const [k, b] of this.buckets) if (now - b.at > refillMs) this.buckets.delete(k);
    }
    const b = this.buckets.get(key);
    const tokens = b ? Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSecond) : this.burst;
    this.buckets.set(key, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1;
  }
}
