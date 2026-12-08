"use client";

import type { FFmpeg } from "@ffmpeg/ffmpeg";

/**
 * O ffmpeg.wasm é servido de /public/ffmpeg (ver scripts/copy-ffmpeg.mjs) e
 * importado em tempo de execução, fora do bundler. Usamos o core single-thread,
 * que dispensa os cabeçalhos COOP/COEP.
 */
let instance: Promise<FFmpeg> | null = null;
let logBuffer: string[] = [];
let progressListener: ((ratio: number) => void) | null = null;

export function getFFmpeg(): Promise<FFmpeg> {
  if (!instance) {
    instance = (async () => {
      const base = new URL("/ffmpeg/", window.location.href).href;
      const mod: typeof import("@ffmpeg/ffmpeg") = await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ `${base}index.js`
      );
      const ffmpeg = new mod.FFmpeg();
      ffmpeg.on("log", ({ message }) => {
        logBuffer.push(message);
        if (logBuffer.length > 2000) logBuffer = logBuffer.slice(-1000);
      });
      ffmpeg.on("progress", ({ progress }) => {
        if (progressListener && Number.isFinite(progress)) {
          progressListener(Math.max(0, Math.min(1, progress)));
        }
      });
      await ffmpeg.load({
        coreURL: `${base}ffmpeg-core.js`,
        wasmURL: `${base}ffmpeg-core.wasm`,
      });
      return ffmpeg;
    })().catch((err) => {
      instance = null;
      throw err;
    });
  }
  return instance;
}

// Uma execução por vez: a instância do ffmpeg é única.
let queue: Promise<unknown> = Promise.resolve();

export interface ExecResult {
  code: number;
  logs: string[];
}

export function runFFmpeg(
  args: string[],
  onProgress?: (ratio: number) => void,
): Promise<ExecResult> {
  const job = queue.then(async () => {
    const ffmpeg = await getFFmpeg();
    logBuffer = [];
    progressListener = onProgress ?? null;
    try {
      const code = await ffmpeg.exec(args);
      return { code, logs: [...logBuffer] };
    } finally {
      progressListener = null;
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

export async function writeFile(name: string, data: Uint8Array): Promise<void> {
  const ffmpeg = await getFFmpeg();
  await ffmpeg.writeFile(name, data);
}

export async function readFile(name: string): Promise<Uint8Array> {
  const ffmpeg = await getFFmpeg();
  const data = await ffmpeg.readFile(name);
  if (typeof data === "string") return new TextEncoder().encode(data);
  return data;
}

export async function removeFile(name: string): Promise<void> {
  const ffmpeg = await getFFmpeg();
  try {
    await ffmpeg.deleteFile(name);
  } catch {
    /* arquivo inexistente */
  }
}

export async function mkdir(name: string): Promise<void> {
  const ffmpeg = await getFFmpeg();
  try {
    await ffmpeg.createDir(name);
  } catch {
    /* já existe */
  }
}

export async function removeDir(name: string): Promise<void> {
  const ffmpeg = await getFFmpeg();
  try {
    const entries = await ffmpeg.listDir(name);
    for (const e of entries) {
      if (!e.isDir) await ffmpeg.deleteFile(`${name}/${e.name}`);
    }
    await ffmpeg.deleteDir(name);
  } catch {
    /* não existe */
  }
}
