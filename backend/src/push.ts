import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { log } from './util.ts';

export interface PushMessage {
  token: string;
  /** Mensaje data-only: FCM exige que todos los valores sean texto. */
  data: Record<string, string>;
  high: boolean;
  ttlS: number;
  collapseKey: string;
}
export type PushResult = 'ok' | 'invalid_token' | 'failed';
export interface PushSender { send(msg: PushMessage): Promise<PushResult> }

/** Driver de DEV: registra el push en el log en lugar de enviarlo. */
export class LogPush implements PushSender {
  async send(msg: PushMessage): Promise<PushResult> {
    log('info', 'push (simulado)', { visit_id: msg.data.visit_id, kind: msg.data.kind, token: msg.token.slice(0, 12), high: msg.high });
    return 'ok';
  }
}

interface ServiceAccount { project_id: string; client_email: string; private_key: string; token_uri: string }

/** FCM HTTP v1 con autenticación de cuenta de servicio. */
export class FcmPush implements PushSender {
  private readonly account: ServiceAccount;
  private readonly baseUrl: string;
  private access: { token: string; expiresAt: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(account: ServiceAccount, baseUrl = 'https://fcm.googleapis.com') {
    this.account = account;
    this.baseUrl = baseUrl;
  }

  static async fromFile(path: string): Promise<FcmPush> {
    const account = JSON.parse(await readFile(path, 'utf8')) as ServiceAccount;
    for (const k of ['project_id', 'client_email', 'private_key', 'token_uri'] as const) {
      if (!account[k]) throw new Error(`FCM_SERVICE_ACCOUNT: falta ${k}`);
    }
    return new FcmPush(account);
  }

  private accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt > Date.now() + 60_000) return Promise.resolve(this.access.token);
    this.pending ??= this.fetchToken().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async fetchToken(): Promise<string> {
    const iat = Math.floor(Date.now() / 1000);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
      iss: this.account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: this.account.token_uri, iat, exp: iat + 3600,
    })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.account.private_key, 'base64url');
    const res = await fetch(this.account.token_uri, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`OAuth de FCM respondió ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.access = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  async send(msg: PushMessage): Promise<PushResult> {
    const body = JSON.stringify({
      message: {
        token: msg.token,
        data: msg.data,
        android: { priority: msg.high ? 'HIGH' : 'NORMAL', ttl: `${msg.ttlS}s`, collapse_key: msg.collapseKey },
      },
    });
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`${this.baseUrl}/v1/projects/${this.account.project_id}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) return 'ok';
        const text = await res.text();
        if (res.status === 404 && text.includes('UNREGISTERED')) return 'invalid_token';
        if (res.status === 403 && text.includes('SENDER_ID_MISMATCH')) return 'invalid_token';
        if (res.status === 400 && text.includes('message.token')) return 'invalid_token';
        if (res.status === 401) this.access = null;
        else if (res.status !== 429 && res.status < 500) {
          log('error', 'FCM rechazó el push', { status: res.status, body: text.slice(0, 300) });
          return 'failed';
        }
      } catch (err) {
        log('warn', 'Falló un intento de push', { attempt, err });
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 200 * attempt));
    }
    return 'failed';
  }
}
