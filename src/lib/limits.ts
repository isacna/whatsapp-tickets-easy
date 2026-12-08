/**
 * Limites de figurinhas do WhatsApp, conforme o README Android oficial
 * (https://github.com/WhatsApp/stickers/blob/main/Android/README.md): 512x512 px, WebP, estática até 100 KB,
 * animada até 500 KB, animação até 10 s e cada quadro com no mínimo 8 ms.
 */
export const STICKER = {
  size: 512,
  staticMaxBytes: 100 * 1024,
  animatedMaxBytes: 500 * 1024,
  maxDurationSec: 10,
  minFrameMs: 8,
} as const;

/**
 * Figurinhas com som: uma figurinha capturada (dez/2026) tem WebP animado + áudio
 * Opus de 5 s, e o editor do WhatsApp corta vídeos para ~6 s. Usamos 5 s.
 */
export const SOUND_STICKER = {
  maxSec: 5,
} as const;

/** Limites de entrada, porque o ffmpeg.wasm roda na memória do navegador. */
export const INPUT = {
  maxBytes: 60 * 1024 * 1024,
  maxDurationSec: 60,
} as const;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
