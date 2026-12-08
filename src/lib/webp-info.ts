/**
 * Leitura do cabeçalho de arquivos WebP (RIFF), sem decodificar pixels.
 * Usada para detectar figurinhas animadas na entrada e validar a saída.
 */
export interface WebPInfo {
  width: number;
  height: number;
  animated: boolean;
  alpha: boolean;
  frameCount: number;
  /** Duração total em ms (0 para estática). */
  durationMs: number;
  /** Menor duração de quadro em ms (0 para estática). */
  minFrameMs: number;
}

function u24(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}

function fourcc(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

export function isWebP(b: Uint8Array): boolean {
  return b.length >= 12 && fourcc(b, 0) === "RIFF" && fourcc(b, 8) === "WEBP";
}

export function parseWebP(b: Uint8Array): WebPInfo | null {
  if (!isWebP(b)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const info: WebPInfo = {
    width: 0,
    height: 0,
    animated: false,
    alpha: false,
    frameCount: 0,
    durationMs: 0,
    minFrameMs: 0,
  };
  let minFrame = Infinity;
  let o = 12;
  while (o + 8 <= b.length) {
    const id = fourcc(b, o);
    const size = view.getUint32(o + 4, true);
    const data = o + 8;
    if (id === "VP8X" && size >= 10) {
      const flags = b[data];
      info.animated = (flags & 0x02) !== 0;
      info.alpha = (flags & 0x10) !== 0;
      info.width = u24(b, data + 4) + 1;
      info.height = u24(b, data + 7) + 1;
    } else if (id === "ANMF" && size >= 16) {
      const dur = u24(b, data + 12);
      info.frameCount++;
      info.durationMs += dur;
      minFrame = Math.min(minFrame, dur);
    } else if (id === "VP8 " && size >= 10 && info.width === 0) {
      info.width = view.getUint16(data + 6, true) & 0x3fff;
      info.height = view.getUint16(data + 8, true) & 0x3fff;
      info.frameCount = 1;
    } else if (id === "VP8L" && size >= 5 && info.width === 0) {
      const bits = view.getUint32(data + 1, true);
      info.width = (bits & 0x3fff) + 1;
      info.height = ((bits >> 14) & 0x3fff) + 1;
      info.alpha = ((bits >> 28) & 1) === 1;
      info.frameCount = 1;
    }
    o = data + size + (size & 1);
  }
  if (!info.animated && info.frameCount === 0) info.frameCount = 1;
  info.minFrameMs = Number.isFinite(minFrame) ? minFrame : 0;
  return info;
}
