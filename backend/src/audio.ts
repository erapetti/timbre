/** Validación de mensajes de voz por contenido: formato real y duración, sin transcodificar. */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './util.ts';

export interface AudioInfo { mime: 'audio/webm;codecs=opus' | 'audio/mp4'; ext: 'webm' | 'm4a'; durationS: number }
export const MAX_AUDIO_BYTES = 1_500_000;

/** Devuelve null si no es un audio WebM/Opus o MP4 reconocible. */
export function inspectAudio(buf: Buffer): AudioInfo | null {
  try {
    if (buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3) {
      const d = webmOpusDuration(buf);
      return d === null ? null : { mime: 'audio/webm;codecs=opus', ext: 'webm', durationS: d };
    }
    if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
      const d = mp4AudioDuration(buf);
      return d === null ? null : { mime: 'audio/mp4', ext: 'm4a', durationS: d };
    }
  } catch (err) {
    if (!(err instanceof RangeError)) throw err; // archivo truncado
  }
  return null;
}

// ── WebM (EBML) ──

const EBML = { DocType: 0x4282, Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackType: 0x83, CodecID: 0x86, Cluster: 0x1f43b675, Timecode: 0xe7, BlockGroup: 0xa0, Block: 0xa1, SimpleBlock: 0xa3 };
const EBML_MASTER = new Set([0x1a45dfa3, EBML.Segment, EBML.Info, EBML.Tracks, EBML.TrackEntry, EBML.Cluster, EBML.BlockGroup]);

/** Duración de un paquete Opus en ms, a partir de su byte TOC (RFC 6716, 3.1). */
function opusPacketMs(b: Buffer, at: number): number {
  const toc = b.readUInt8(at);
  const cfg = toc >> 3;
  const frame = cfg < 12 ? [10, 20, 40, 60][cfg & 3]! : cfg < 16 ? [10, 20][cfg & 1]! : [2.5, 5, 10, 20][cfg & 3]!;
  const code = toc & 3;
  return frame * (code === 0 ? 1 : code < 3 ? 2 : b.readUInt8(at + 1) & 0x3f);
}

/**
 * MediaRecorder no escribe la duración en la cabecera, así que se toma del último bloque. También se suma
 * lo que dura cada paquete: así no alcanza con falsear los timecodes para pasar el límite.
 */
function webmOpusDuration(b: Buffer): number | null {
  let pos = 0;
  let docType = '';
  let scale = 1_000_000;
  let codec = '';
  let trackType = 0;
  let cluster = 0;
  let first: number | null = null;
  let end = 0;
  let packets = 0;
  while (pos < b.length) {
    const idLen = Math.clz32(b.readUInt8(pos)) - 23;
    if (idLen > 4) return null;
    const id = b.readUIntBE(pos, idLen);
    pos += idLen;
    if (pos >= b.length) break;
    const sizeByte = b.readUInt8(pos);
    const sizeLen = Math.clz32(sizeByte) - 23;
    if (sizeLen > 8) return null;
    let size = sizeByte & (0xff >> sizeLen);
    let unknown = size === 0xff >> sizeLen;
    for (let i = 1; i < sizeLen; i++) {
      const x = b.readUInt8(pos + i);
      unknown &&= x === 0xff;
      size = size * 256 + x;
    }
    pos += sizeLen;
    if (EBML_MASTER.has(id)) continue; // se recorre el contenido en orden, sin importar el tamaño declarado
    if (unknown) return null;
    if (pos + size > b.length) break; // último elemento truncado
    if (id === EBML.DocType) docType = b.toString('latin1', pos, pos + size);
    else if (id === EBML.TimecodeScale) scale = b.readUIntBE(pos, Math.min(size, 6));
    else if (id === EBML.TrackType) {
      if (trackType) return null; // más de una pista: no es un mensaje de voz
      trackType = b.readUInt8(pos);
    } else if (id === EBML.CodecID) codec = b.toString('latin1', pos, pos + size);
    else if (id === EBML.Timecode) cluster = size ? b.readUIntBE(pos, Math.min(size, 6)) : 0;
    else if ((id === EBML.SimpleBlock || id === EBML.Block) && size > 4) {
      const trackLen = Math.clz32(b.readUInt8(pos)) - 23;
      const at = ((cluster + b.readInt16BE(pos + trackLen)) * scale) / 1e6;
      const ms = opusPacketMs(b, pos + trackLen + 3);
      first ??= at;
      end = Math.max(end, at + ms);
      packets += ms;
    }
    pos += size;
  }
  if (docType !== 'webm' || codec !== 'A_OPUS' || trackType !== 2 || first === null) return null;
  return Math.max(end - first, packets) / 1000;
}

// ── MP4 ──

interface Box { type: string; start: number; end: number }
function boxes(b: Buffer, start: number, end: number): Box[] {
  const out: Box[] = [];
  for (let p = start; p + 8 <= end; ) {
    let size = b.readUInt32BE(p);
    let head = 8;
    if (size === 1) {
      size = Number(b.readBigUInt64BE(p + 8));
      head = 16;
    } else if (size === 0) size = end - p;
    if (size < head) break;
    out.push({ type: b.toString('latin1', p + 4, p + 8), start: p + head, end: Math.min(p + size, end) });
    p += size;
  }
  return out;
}

function mp4AudioDuration(b: Buffer): number | null {
  const top = boxes(b, 0, b.length);
  const child = (box: Box | undefined, type: string) => (box ? boxes(b, box.start, box.end).find((x) => x.type === type) : undefined);
  const moov = top.find((x) => x.type === 'moov');
  if (!moov) return null;
  const traks = boxes(b, moov.start, moov.end).filter((x) => x.type === 'trak');
  if (traks.length !== 1) return null;
  const mdia = child(traks[0], 'mdia');
  const hdlr = child(mdia, 'hdlr');
  const mdhd = child(mdia, 'mdhd');
  if (!hdlr || !mdhd || b.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'soun') return null;
  const timescale = b.readUInt32BE(mdhd.start + (b.readUInt8(mdhd.start) === 1 ? 20 : 12));
  if (!timescale) return null;

  // Duración real: suma de las muestras (stts) más las de los fragmentos, si es un MP4 fragmentado.
  let units = 0;
  const stts = child(child(child(mdia, 'minf'), 'stbl'), 'stts');
  if (stts) {
    const n = b.readUInt32BE(stts.start + 4);
    for (let i = 0, p = stts.start + 8; i < n && p + 8 <= stts.end; i++, p += 8) units += b.readUInt32BE(p) * b.readUInt32BE(p + 4);
  }
  const trex = child(child(moov, 'mvex'), 'trex');
  const trexDefault = trex ? b.readUInt32BE(trex.start + 12) : 0;
  for (const moof of top.filter((x) => x.type === 'moof')) {
    for (const traf of boxes(b, moof.start, moof.end).filter((x) => x.type === 'traf')) {
      let sampleDuration = trexDefault;
      const tfhd = child(traf, 'tfhd');
      if (tfhd) {
        const flags = b.readUInt32BE(tfhd.start) & 0xffffff;
        const at = tfhd.start + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
        if (flags & 8) sampleDuration = b.readUInt32BE(at);
      }
      for (const trun of boxes(b, traf.start, traf.end).filter((x) => x.type === 'trun')) {
        const flags = b.readUInt32BE(trun.start) & 0xffffff;
        const n = b.readUInt32BE(trun.start + 4);
        if (!(flags & 0x100)) {
          units += n * sampleDuration;
          continue;
        }
        const stride = 4 * [0x100, 0x200, 0x400, 0x800].filter((f) => flags & f).length;
        for (let i = 0, p = trun.start + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0); i < n && p + 4 <= trun.end; i++, p += stride) units += b.readUInt32BE(p);
      }
    }
  }
  return units > 0 ? units / timescale : null;
}

/** Valida y guarda el audio. Devuelve lo que va a la base; el archivo queda fuera de ella. */
export async function storeAudio(dir: string, buf: Buffer, maxS: number, now: Date) {
  if (buf.length > MAX_AUDIO_BYTES) throw new ApiError(413, 'audio_too_large', 'El audio es demasiado grande');
  const info = inspectAudio(buf);
  if (!info) throw new ApiError(415, 'unsupported_audio', 'El audio tiene que ser WebM/Opus o MP4');
  if (info.durationS > maxS + 2) throw new ApiError(422, 'audio_too_long', `El audio dura más de ${maxS} segundos`);
  const key = path.posix.join(now.toISOString().slice(0, 7), `${randomUUID()}.${info.ext}`);
  const file = path.join(dir, key);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o750 });
  await writeFile(`${file}.tmp`, buf, { mode: 0o640 });
  await rename(`${file}.tmp`, file);
  return { key, mime: info.mime, durationS: Math.round(info.durationS * 100) / 100, size: buf.length };
}
