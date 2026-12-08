"use client";

import { decodeAnimatedWebP } from "./decode-webp";
import { mkdir, readFile, removeDir, removeFile, runFFmpeg, writeFile } from "./ffmpeg";
import { INPUT, SOUND_STICKER, STICKER } from "./limits";
import { hasText, renderTextPng, type TextOptions } from "./text-overlay";
import { parseWebP, type WebPInfo } from "./webp-info";

export type SourceKind = "video" | "animated" | "image";

export interface Source {
  kind: SourceKind;
  /** Argumentos de entrada do ffmpeg (ex.: ["-i", "in.mp4"]). */
  inputArgs: string[];
  durationSec: number;
  hasAudio: boolean;
  width: number;
  height: number;
  /** URL de pré-visualização (object URL do arquivo original). */
  previewUrl: string;
  mime: string;
  name: string;
}

export type Fit = "contain" | "cover";

export interface EditOptions {
  start: number;
  end: number;
  speed: number;
  fps: number;
  fit: Fit;
  /** null = fundo transparente (só na figurinha; o MP4 usa branco). */
  background: string | null;
  text: TextOptions;
  /** Duração do vídeo gerado a partir de uma imagem estática. */
  imageDurationSec: number;
}

export type AudioMode = "original" | "none" | "file";

export interface AudioOptions {
  mode: AudioMode;
  file: File | null;
  fileStart: number;
  volume: number;
}

export interface StickerResult {
  bytes: Uint8Array;
  info: WebPInfo | null;
  animated: boolean;
  limitBytes: number;
  quality: number;
  fps: number;
  checks: Check[];
  /** Preenchido quando a animação precisou ser encurtada para caber no limite. */
  trimmedToSec: number | null;
}

export interface Check {
  label: string;
  ok: boolean;
}

const SRC_DIR = "src";

function parseDuration(logs: string[]): number {
  for (const l of logs) {
    const m = l.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return 0;
}

function parseVideoSize(logs: string[]): { width: number; height: number } {
  for (const l of logs) {
    if (!l.includes("Video:")) continue;
    const m = l.match(/,\s*(\d{2,5})x(\d{2,5})/);
    if (m) return { width: Number(m[1]), height: Number(m[2]) };
  }
  return { width: 0, height: 0 };
}

function extFor(mime: string, name: string): string {
  const fromName = name.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  const map: Record<string, string> = {
    "image/gif": "gif",
    "image/webp": "webp",
    "image/png": "png",
    "image/jpeg": "jpg",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
  };
  return map[mime] ?? "bin";
}

/** Grava o arquivo de entrada no FS do ffmpeg e descobre tipo, duração e áudio. */
export async function prepareSource(file: Blob, name: string): Promise<Source> {
  if (file.size > INPUT.maxBytes) {
    throw new Error(`Arquivo muito grande (máx. ${INPUT.maxBytes / 1024 / 1024} MB).`);
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const mime = file.type || "";
  const previewUrl = URL.createObjectURL(file);
  await removeDir(SRC_DIR);
  await mkdir(SRC_DIR);

  const webp = parseWebP(data);
  if (webp?.animated) {
    const { frames, width, height } = await decodeAnimatedWebP(data);
    const lines = ["ffconcat version 1.0"];
    let total = 0;
    for (let i = 0; i < frames.length; i++) {
      const fname = `f${String(i).padStart(4, "0")}.png`;
      await writeFile(`${SRC_DIR}/${fname}`, frames[i].png);
      lines.push(`file '${fname}'`, `duration ${(frames[i].durationMs / 1000).toFixed(3)}`);
      total += frames[i].durationMs / 1000;
    }
    // O demuxer concat ignora a duração do último item sem esta repetição.
    lines.push(`file 'f${String(frames.length - 1).padStart(4, "0")}.png'`);
    await writeFile(`${SRC_DIR}/list.txt`, new TextEncoder().encode(lines.join("\n")));
    return {
      kind: "animated",
      inputArgs: ["-f", "concat", "-safe", "0", "-i", `${SRC_DIR}/list.txt`],
      durationSec: total,
      hasAudio: false,
      width,
      height,
      previewUrl,
      mime: "image/webp",
      name,
    };
  }

  const path = `${SRC_DIR}/input.${extFor(mime, name)}`;
  await writeFile(path, data);
  const probe = await runFFmpeg(["-hide_banner", "-i", path]);
  const duration = parseDuration(probe.logs);
  const size = parseVideoSize(probe.logs);
  const hasAudio = probe.logs.some((l) => /Stream #.*Audio:/.test(l));
  if (!probe.logs.some((l) => /Stream #.*Video:/.test(l))) {
    throw new Error("Formato não reconhecido. Use vídeo (MP4, WebM, MOV), GIF ou imagem.");
  }

  const isStill =
    (mime.startsWith("image/") && mime !== "image/gif") ||
    (webp !== null && !webp.animated) ||
    duration === 0;
  if (isStill) {
    return {
      kind: "image",
      inputArgs: ["-i", path],
      durationSec: 0,
      hasAudio: false,
      ...size,
      previewUrl,
      mime,
      name,
    };
  }
  if (duration > INPUT.maxDurationSec * 3) {
    throw new Error(`Vídeo muito longo. Corte antes para até ${INPUT.maxDurationSec * 3} s.`);
  }
  return {
    kind: mime === "image/gif" ? "animated" : "video",
    inputArgs: ["-i", path],
    durationSec: duration,
    hasAudio,
    ...size,
    previewUrl,
    mime,
    name,
  };
}

/** Duração final (após corte e velocidade) em segundos. */
export function outputDuration(src: Source, e: EditOptions): number {
  if (src.kind === "image") return e.imageDurationSec;
  return Math.max(0.1, (e.end - e.start) / e.speed);
}

function hexToFfmpeg(hex: string): string {
  return `0x${hex.replace("#", "")}`;
}

function videoChain(src: Source, e: EditOptions, opts: { fps: number; forMp4: boolean }): string {
  const S = STICKER.size;
  const parts: string[] = [];
  if (src.kind !== "image") {
    parts.push(
      `trim=start=${e.start.toFixed(3)}:duration=${(e.end - e.start).toFixed(3)}`,
      "setpts=PTS-STARTPTS",
    );
    if (e.speed !== 1) parts.push(`setpts=PTS/${e.speed}`);
  }
  if (src.kind !== "image" || opts.forMp4) parts.push(`fps=${opts.fps}`);
  const bg = e.background ?? (opts.forMp4 ? "#ffffff" : null);
  const color = bg ? hexToFfmpeg(bg) : "0x00000000";
  if (e.fit === "contain") {
    parts.push(
      `scale=${S}:${S}:force_original_aspect_ratio=decrease:flags=lanczos`,
      "format=rgba",
      `pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2:color=${color}`,
    );
  } else {
    parts.push(
      `scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${S}:${S}`,
      "format=rgba",
    );
  }
  if (bg) {
    // Achata a transparência da fonte (ex.: GIF/PNG) sobre a cor de fundo.
    parts.push(`split[fg0][fg1];[fg0]drawbox=c=${color}:t=fill:replace=1[bgc];[bgc][fg1]overlay=format=auto`);
  }
  parts.push("setsar=1");
  return parts.join(",");
}

/** Monta o filter_complex comum: entrada 0 = fonte, entrada 1 = PNG do texto (opcional). */
function videoGraph(
  src: Source,
  e: EditOptions,
  opts: { fps: number; forMp4: boolean; withText: boolean },
): string {
  const finalFmt = opts.forMp4 ? "yuv420p" : "yuva420p";
  const chain = videoChain(src, e, opts);
  if (!opts.withText) return `[0:v]${chain},format=${finalFmt}[v]`;
  return `[0:v]${chain}[base];[1:v]format=rgba[txt];[base][txt]overlay=0:0:format=auto,format=${finalFmt}[v]`;
}

async function prepareText(e: EditOptions): Promise<string[]> {
  if (!hasText(e.text)) return [];
  await writeFile("text.png", await renderTextPng(e.text));
  return ["-i", "text.png"];
}

function sourceInput(src: Source, e: EditOptions, forMp4: boolean): string[] {
  if (src.kind === "image" && forMp4) {
    return ["-loop", "1", "-t", e.imageDurationSec.toFixed(3), ...src.inputArgs];
  }
  if (src.kind === "video") {
    // Limita a leitura ao trecho usado (o trim do filtro faz o corte exato).
    return ["-t", (e.end + 0.5).toFixed(3), ...src.inputArgs];
  }
  return src.inputArgs;
}

interface Attempt {
  q: number;
  fps: number;
}

function attemptsFor(fps: number): Attempt[] {
  const list: Attempt[] = [
    { q: 80, fps },
    { q: 65, fps },
    { q: 50, fps },
    { q: 40, fps: Math.min(fps, 15) },
    { q: 30, fps: Math.min(fps, 12) },
    { q: 20, fps: Math.min(fps, 10) },
    { q: 10, fps: Math.min(fps, 8) },
  ];
  return list.filter((a, i) => i === 0 || a.q < list[0].q);
}

/**
 * Gera a figurinha WebP. Para animadas, reduz qualidade e fps até caber no
 * limite de 500 KB; para estáticas, até 100 KB.
 */
export async function makeSticker(
  src: Source,
  e: EditOptions,
  onProgress?: (ratio: number, status: string) => void,
): Promise<StickerResult> {
  const animated = src.kind !== "image";
  const limit = animated ? STICKER.animatedMaxBytes : STICKER.staticMaxBytes;
  const textArgs = await prepareText(e);
  const duration = outputDuration(src, e);
  const attempts = animated
    ? attemptsFor(e.fps)
    : [80, 65, 50, 35, 20, 10].map((q) => ({ q, fps: 1 }));

  const encode = async (a: Attempt, maxSec: number, status: string): Promise<Uint8Array> => {
    onProgress?.(0, status);
    const out = "sticker.webp";
    await removeFile(out);
    const args = [
      ...sourceInput(src, e, false),
      ...textArgs,
      "-filter_complex",
      videoGraph(src, e, { fps: a.fps, forMp4: false, withText: textArgs.length > 0 }),
      "-map",
      "[v]",
      "-an",
      "-c:v",
      animated ? "libwebp_anim" : "libwebp",
      "-lossless",
      "0",
      "-q:v",
      String(a.q),
      "-compression_level",
      "4",
      ...(animated ? ["-loop", "0", "-t", maxSec.toFixed(3)] : ["-frames:v", "1"]),
      "-y",
      out,
    ];
    const res = await runFFmpeg(args, (r) => onProgress?.(r, status));
    if (res.code !== 0) {
      throw new Error(`Falha ao gerar a figurinha.\n${res.logs.slice(-8).join("\n")}`);
    }
    return readFile(out);
  };

  let maxSec = Math.min(duration, STICKER.maxDurationSec);
  let best: { bytes: Uint8Array; a: Attempt } | null = null;
  let n = 0;
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    n++;
    const bytes = await encode(
      a,
      maxSec,
      `Gerando figurinha (tentativa ${n}: qualidade ${a.q}${animated ? `, ${a.fps} fps` : ""})`,
    );
    best = { bytes, a };
    if (bytes.length <= limit) break;
    // Muito acima do limite: pula etapas intermediárias que não vão resolver.
    if (bytes.length > limit * 2.5) i++;
    if (bytes.length > limit * 5) i++;
  }

  // Último recurso para animações muito pesadas: encurtar até caber.
  let trimmedToSec: number | null = null;
  for (let k = 0; animated && best && best.bytes.length > limit && k < 3; k++) {
    const last = attempts[attempts.length - 1];
    const next = Math.max(0.5, maxSec * (limit / best.bytes.length) * 0.9);
    if (next >= maxSec) break;
    maxSec = next;
    n++;
    const bytes = await encode(last, maxSec, `Encurtando para ${maxSec.toFixed(1)} s para caber no limite`);
    best = { bytes, a: last };
    trimmedToSec = maxSec;
  }
  if (!best) throw new Error("Nenhuma saída gerada.");

  const info = parseWebP(best.bytes);
  const checks: Check[] = [
    {
      label: `Tamanho ${STICKER.size}×${STICKER.size} px`,
      ok: info?.width === STICKER.size && info?.height === STICKER.size,
    },
    {
      label: `Arquivo até ${limit / 1024} KB`,
      ok: best.bytes.length <= limit,
    },
  ];
  if (animated) {
    checks.push(
      { label: "WebP animado", ok: info?.animated === true },
      {
        label: `Duração até ${STICKER.maxDurationSec} s`,
        ok: (info?.durationMs ?? 0) <= STICKER.maxDurationSec * 1000 + 50,
      },
      {
        label: `Quadros com pelo menos ${STICKER.minFrameMs} ms`,
        ok: (info?.minFrameMs ?? 0) >= STICKER.minFrameMs,
      },
    );
  }
  return {
    bytes: best.bytes,
    info,
    animated,
    limitBytes: limit,
    quality: best.a.q,
    fps: best.a.fps,
    checks,
    trimmedToSec,
  };
}

async function prepareAudio(
  src: Source,
  e: EditOptions,
  audio: AudioOptions,
  inputIndex: number,
): Promise<{ args: string[]; graph: string } | null> {
  const dur = Math.min(outputDuration(src, e), SOUND_STICKER.maxSec);
  // O corte final garante o mesmo limite do vídeo também no áudio avulso.
  const vol = `volume=${audio.volume.toFixed(2)},atrim=duration=${dur.toFixed(3)}`;
  if (audio.mode === "file" && audio.file) {
    const ext = extFor(audio.file.type, audio.file.name);
    await writeFile(`audio.${ext}`, new Uint8Array(await audio.file.arrayBuffer()));
    return {
      args: ["-i", `audio.${ext}`],
      graph: `[${inputIndex}:a]atrim=start=${audio.fileStart.toFixed(3)}:duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS,${vol}[a]`,
    };
  }
  if (audio.mode === "original" && src.hasAudio && src.kind === "video") {
    const tempo = e.speed !== 1 ? `,atempo=${e.speed}` : "";
    return {
      args: [],
      graph: `[0:a]atrim=start=${e.start.toFixed(3)}:duration=${(e.end - e.start).toFixed(3)},asetpts=PTS-STARTPTS${tempo},${vol}[a]`,
    };
  }
  return null;
}

/**
 * Gera o MP4 quadrado (H.264 + AAC) para virar figurinha com som no editor do
 * WhatsApp (Criar figurinha → escolher vídeo → Adicionar som).
 */
export async function makeSoundVideo(
  src: Source,
  e: EditOptions,
  audio: AudioOptions,
  onProgress?: (ratio: number, status: string) => void,
): Promise<Uint8Array> {
  const status = "Gerando vídeo com som";
  onProgress?.(0, status);
  const textArgs = await prepareText(e);
  const audioIndex = 1 + (textArgs.length ? 1 : 0);
  const a = await prepareAudio(src, e, audio, audioIndex);
  const dur = Math.min(outputDuration(src, e), SOUND_STICKER.maxSec);
  let graph = videoGraph(src, e, { fps: e.fps, forMp4: true, withText: textArgs.length > 0 });
  if (a) graph += `;${a.graph}`;
  const out = "sound.mp4";
  await removeFile(out);
  const args = [
    ...sourceInput(src, e, true),
    ...textArgs,
    ...(a?.args ?? []),
    "-filter_complex",
    graph,
    "-map",
    "[v]",
    ...(a ? ["-map", "[a]", "-c:a", "aac", "-b:a", "128k"] : ["-an"]),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-t",
    dur.toFixed(3),
    "-y",
    out,
  ];
  const res = await runFFmpeg(args, (r) => onProgress?.(r, status));
  if (res.code !== 0) {
    throw new Error(`Falha ao gerar o vídeo.\n${res.logs.slice(-8).join("\n")}`);
  }
  return readFile(out);
}

/** Exporta só o áudio (M4A) para usar em "Adicionar som → Arquivos" no WhatsApp. */
export async function makeAudioOnly(
  src: Source,
  e: EditOptions,
  audio: AudioOptions,
  onProgress?: (ratio: number, status: string) => void,
): Promise<Uint8Array | null> {
  const status = "Extraindo áudio";
  onProgress?.(0, status);
  const a = await prepareAudio(src, e, audio, 0);
  if (!a) return null;
  const out = "sound.m4a";
  await removeFile(out);
  const inputs = a.args.length ? a.args : src.inputArgs;
  const res = await runFFmpeg(
    [...inputs, "-filter_complex", a.graph, "-map", "[a]", "-vn", "-c:a", "aac", "-b:a", "128k", "-y", out],
    (r) => onProgress?.(r, status),
  );
  if (res.code !== 0) {
    throw new Error(`Falha ao extrair o áudio.\n${res.logs.slice(-8).join("\n")}`);
  }
  return readFile(out);
}
