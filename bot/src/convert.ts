/**
 * Converte um vídeo no formato de uma figurinha com som real (capturada em dez/2026):
 * WebP animado 512x512 ≤ 500 KB + OGG Opus mono 48 kHz ~64 kbps, até 5 s.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";

const run = promisify(execFile);
export const SIZE = 512;
export const MAX_WEBP_BYTES = 500 * 1024;
export const MAX_SECONDS = 5;

export interface ConvertOptions {
  /** Arquivo de vídeo de entrada. */
  video: string;
  /** Áudio alternativo (senão usa o do vídeo). */
  audio?: string | null;
  start?: number;
  secs?: number;
  log?: (msg: string) => void;
}

export interface SoundSticker {
  webp: Buffer;
  ogg: Buffer;
  seconds: number;
}

async function ffmpeg(args: string[]): Promise<string> {
  if (!ffmpegPath) throw new Error("ffmpeg-static não encontrado.");
  const { stderr } = await run(ffmpegPath as unknown as string, ["-hide_banner", "-y", ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stderr;
}

/** Duração do arquivo em segundos (0 se desconhecida). */
export async function probeDuration(file: string): Promise<number> {
  try {
    await ffmpeg(["-i", file]);
  } catch (err) {
    // `ffmpeg -i` sem saída termina com erro, mas imprime a duração.
    const m = String((err as { stderr?: string }).stderr ?? "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return 0;
}

async function makeWebp(o: Required<Omit<ConvertOptions, "audio">>, dir: string): Promise<Buffer> {
  const out = join(dir, "sticker.webp");
  const attempts = [
    { fps: 15, q: 75 },
    { fps: 12, q: 60 },
    { fps: 10, q: 50 },
    { fps: 8, q: 40 },
    { fps: 8, q: 25 },
    { fps: 6, q: 15 },
  ];
  let last: Buffer | null = null;
  for (const { fps, q } of attempts) {
    const vf =
      `fps=${fps},scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,` +
      `pad=${SIZE}:${SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`;
    await ffmpeg([
      "-loglevel", "error",
      "-ss", String(o.start), "-t", String(o.secs), "-i", o.video,
      "-vf", vf, "-an", "-c:v", "libwebp_anim", "-lossless", "0", "-q:v", String(q),
      "-compression_level", "6", "-loop", "0", out,
    ]);
    last = readFileSync(out);
    o.log(`webp: ${fps} fps, q${q} → ${(last.length / 1024).toFixed(0)} KB`);
    if (last.length <= MAX_WEBP_BYTES) return last;
  }
  if (!last) throw new Error("Falha ao gerar o WebP.");
  throw new Error("A figurinha não coube em 500 KB. Use um trecho mais curto ou mais simples.");
}

async function makeOpus(o: Required<ConvertOptions>, dir: string): Promise<Buffer> {
  const out = join(dir, "audio.ogg");
  const src = o.audio ?? o.video;
  const seek = o.audio ? [] : ["-ss", String(o.start)];
  await ffmpeg([
    "-loglevel", "error",
    ...seek, "-t", String(o.secs), "-i", src,
    "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "64k", "-application", "audio", out,
  ]);
  const buf = readFileSync(out);
  if (buf.length < 200) throw new Error("O vídeo não tem áudio.");
  return buf;
}

/** Metadados de pacote (EXIF) como nas figurinhas do WhatsApp. */
export function addStickerExif(webp: Buffer, packName = "Figurinhas Fácil"): Buffer {
  if (webp.toString("ascii", 12, 16) !== "VP8X") return webp;
  const json = Buffer.from(
    JSON.stringify({
      "sticker-pack-id": "figurinhas-facil",
      "sticker-pack-name": packName,
      "sticker-pack-publisher": "Figurinhas Fácil",
      emojis: [""],
    }),
    "utf8",
  );
  const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00]);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(json.length);
  const exif = Buffer.concat([head, len, Buffer.from([0x16, 0x00, 0x00, 0x00]), json]);
  const chunkHead = Buffer.alloc(8);
  chunkHead.write("EXIF", 0, "ascii");
  chunkHead.writeUInt32LE(exif.length, 4);
  const pad = exif.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const out = Buffer.concat([webp, chunkHead, exif, pad]);
  out[20] |= 0x08; // flag EXIF no VP8X
  out.writeUInt32LE(out.length - 8, 4); // tamanho RIFF
  return out;
}

export async function videoToSoundSticker(opts: ConvertOptions): Promise<SoundSticker> {
  const dur = await probeDuration(opts.video);
  const start = opts.start ?? 0;
  const available = dur > 0 ? Math.max(0.5, dur - start) : MAX_SECONDS;
  const o = {
    video: opts.video,
    audio: opts.audio ?? null,
    start,
    secs: Math.min(MAX_SECONDS, opts.secs ?? MAX_SECONDS, available),
    log: opts.log ?? (() => undefined),
  };
  const dir = mkdtempSync(join(tmpdir(), "sticker-"));
  try {
    const webp = addStickerExif(await makeWebp(o, dir));
    const ogg = await makeOpus(o as Required<ConvertOptions>, dir);
    o.log(`áudio: opus ${(ogg.length / 1024).toFixed(0)} KB, ${o.secs.toFixed(1)} s`);
    return { webp, ogg, seconds: Math.max(1, Math.round(o.secs)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Grava um buffer num arquivo temporário e devolve o caminho + limpeza. */
export function tempFile(data: Buffer, ext: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "upload-"));
  const path = join(dir, `input.${ext}`);
  writeFileSync(path, data);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
