import { json, runtime } from '../../src/http/api.ts';

export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    await runtime().db.one('SELECT 1 AS ok');
    return json({ status: 'ok' });
  } catch {
    return json({ status: 'error', db: 'unreachable' }, 503);
  }
}
