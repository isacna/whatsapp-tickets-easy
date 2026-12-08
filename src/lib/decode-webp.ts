"use client";

/**
 * O ffmpeg.wasm não decodifica WebP animado (figurinhas existentes). Usamos o
 * ImageDecoder do navegador (WebCodecs) para extrair os quadros já compostos,
 * com as durações originais, e os entregamos ao ffmpeg como sequência PNG.
 */
export interface DecodedFrame {
  png: Uint8Array;
  durationMs: number;
}

const MAX_FRAMES = 400;

export function canDecodeAnimatedWebP(): boolean {
  return typeof window !== "undefined" && "ImageDecoder" in window;
}

export async function decodeAnimatedWebP(
  data: Uint8Array,
): Promise<{ frames: DecodedFrame[]; width: number; height: number }> {
  if (!canDecodeAnimatedWebP()) {
    throw new Error(
      "Este navegador não decodifica WebP animado. Use Chrome ou Edge atualizados.",
    );
  }
  const decoder = new ImageDecoder({ data, type: "image/webp" });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const count = Math.min(track?.frameCount ?? 1, MAX_FRAMES);
    const frames: DecodedFrame[] = [];
    let canvas: OffscreenCanvas | null = null;
    let width = 0;
    let height = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        if (!canvas) {
          width = image.displayWidth;
          height = image.displayHeight;
          canvas = new OffscreenCanvas(width, height);
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas indisponível.");
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0);
        const blob = await canvas.convertToBlob({ type: "image/png" });
        // duration vem em microssegundos; alguns quadros podem não informar.
        const durationMs = image.duration ? image.duration / 1000 : 100;
        frames.push({
          png: new Uint8Array(await blob.arrayBuffer()),
          durationMs: Math.max(10, durationMs),
        });
      } finally {
        image.close();
      }
    }
    return { frames, width, height };
  } finally {
    decoder.close();
  }
}
