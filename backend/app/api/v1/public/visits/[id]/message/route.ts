import { api, json, readBody, visitorAuth } from '../../../../../../../src/http/api.ts';
import { MAX_AUDIO_BYTES, storeAudio } from '../../../../../../../src/audio.ts';
import { MAX_MESSAGES } from '../../../../../../../src/engine.ts';
import { getHousehold } from '../../../../../../../src/store.ts';
import { removeAudio } from '../../../../../../../src/worker.ts';
import { ApiError } from '../../../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const POST = api(async (c) => {
  const { engine, config, db } = c.rt;
  const visit = await visitorAuth(c);
  if (visit.state !== 'EXPIRED') throw new ApiError(409, 'invalid_state', 'Todavía no se puede dejar un mensaje', { state: visit.state });
  const raw = await readBody(c.req, MAX_AUDIO_BYTES + 16 * 1024);
  const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': c.req.headers.get('content-type') ?? '' } }).formData()
    .catch(() => { throw new ApiError(400, 'invalid_form', 'Se esperaba multipart/form-data'); });
  const field = form.get('text');
  const file = form.get('audio');
  const text = typeof field === 'string' ? field.trim() || null : null;
  if (text && text.length > 280) throw new ApiError(422, 'invalid_body', 'El texto no puede tener más de 280 caracteres');
  const hasAudio = file instanceof Blob && file.size > 0;
  if (!text && !hasAudio) throw new ApiError(422, 'invalid_body', 'Falta el texto o el audio');
  let audio = null;
  if (hasAudio) {
    const home = await getHousehold(db);
    if (!home.allowVoiceMessages) throw new ApiError(403, 'voice_not_allowed', 'La casa no acepta mensajes de voz');
    audio = await storeAudio(config.audioDir, Buffer.from(await file.arrayBuffer()), home.voiceMessageMaxS, engine.now());
  }
  try {
    const { id, seq } = await engine.leaveMessage(visit.id, { text, audio });
    return json({ message_id: id, seq, remaining: MAX_MESSAGES - seq }, 201);
  } catch (err) {
    if (audio) await removeAudio(config.audioDir, audio.key);
    throw err;
  }
});
