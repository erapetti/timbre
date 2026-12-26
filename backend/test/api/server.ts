/** Levanta el backend compilado en un proceso aparte, sobre una base recién sembrada. */
process.env.TIMBRE_ENV = 'test';
// Base y audios propios: esta suite puede correr a la vez que la del motor.
process.env.DB_NAME ??= 'timbre_api_test';
process.env.AUDIO_DIR ??= path.resolve(import.meta.dirname, '../../var/audio-api-test');
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { WebSocket } from 'ws';
import { loadConfig } from '../../src/config.ts';
import { openDb } from '../../src/db.ts';
import { resetDatabase, seed, SEED } from '../../src/seed.ts';

const config = loadConfig();
const db = openDb(config);

async function freePort(): Promise<number> {
  const s = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

export async function startServer(extraEnv: Record<string, string> = {}) {
  await resetDatabase(db, config);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const child: ChildProcess = spawn(process.execPath, ['server.ts'], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    env: { ...process.env, NODE_ENV: 'production', TIMBRE_ENV: 'test', TIMBRE_LOG: 'on', PORT: String(port), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (d) => { output += d; });
  child.stderr!.on('data', (d) => { output += d; });
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 150) throw new Error(`El servidor no arrancó:\n${output}`);
    if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  let ip = 0;
  const call = async (method: string, url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string>; raw?: BodyInit } = {}) => {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      ...(opts.raw ? { body: opts.raw } : opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf, text: buf.toString(), json: (type.includes('json') ? JSON.parse(buf.toString()) : null) as any };
  };
  return {
    base, db, call,
    output: () => output,
    reseed: () => seed(db, config),
    ring: async () => {
      const r = await call('POST', `/api/v1/public/${SEED.qrToken}/visits`, { body: {}, headers: { 'x-real-ip': `10.9.0.${++ip}` } });
      if (r.status !== 201) throw new Error(`ring: ${r.status} ${r.text}`);
      return { id: r.json.visit_id as string, token: r.json.visit_token as string };
    },
    socket: (token: string) => openSocket(`${base.replace('http', 'ws')}/ws/member`, token),
    sse: (url: string, headers: Record<string, string> = {}) => openSse(base + url, headers),
    stop: async () => {
      const exited = new Promise<number | null>((r) => child.once('exit', r));
      child.kill('SIGTERM');
      const code = await exited;
      await db.close();
      return code;
    },
  };
}
export type Server = Awaited<ReturnType<typeof startServer>>;

/** Cola de eventos con espera: `next(pred)` devuelve el primero que cumple, ya recibido o por llegar. */
class Inbox {
  readonly all: any[] = [];
  private waiters: (() => void)[] = [];
  push(e: any) {
    this.all.push(e);
    for (const w of this.waiters.splice(0)) w();
  }
  async next(pred: (e: any) => boolean, ms = 3000): Promise<any> {
    const until = Date.now() + ms;
    for (;;) {
      const hit = this.all.find(pred);
      if (hit) return hit;
      const left = until - Date.now();
      if (left <= 0) throw new Error(`No llegó el evento esperado. Recibidos: ${JSON.stringify(this.all)}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => { clearTimeout(t); r(); });
      });
    }
  }
}

async function openSocket(url: string, token: string) {
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  const inbox = new Inbox();
  const closed = new Promise<number>((r) => ws.once('close', r));
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { inbox, closed, send: (o: unknown) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)), close: () => ws.close() };
}

async function openSse(url: string, headers: Record<string, string>) {
  const ctrl = new AbortController();
  const res = await fetch(url, { headers, signal: ctrl.signal });
  const inbox = new Inbox();
  const done = (async () => {
    let buf = '';
    try {
      for await (const chunk of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
        buf += chunk;
        for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
          const data = /^data: (.*)$/m.exec(buf.slice(0, i));
          if (data) inbox.push(JSON.parse(data[1]!));
        }
      }
    } catch { /* cancelado por el test */ }
  })();
  return { status: res.status, headers: res.headers, inbox, done, close: () => ctrl.abort() };
}
