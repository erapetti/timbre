import { memberApi } from '../../../../../../../src/http/api.ts';
import { sendFile } from '../../../../../../../src/http/files.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(async ({ req, rt, params }) => {
  const { key, mime } = await rt.home.messageAudio(params.id!);
  return sendFile(req, rt.config.audioDir, key, mime);
});
