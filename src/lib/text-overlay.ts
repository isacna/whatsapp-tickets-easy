"use client";

import { STICKER } from "./limits";

export interface TextOptions {
  top: string;
  bottom: string;
  color: string;
  stroke: string;
  /** Tamanho da fonte em px no canvas de 512. */
  size: number;
}

export const DEFAULT_TEXT: TextOptions = {
  top: "",
  bottom: "",
  color: "#ffffff",
  stroke: "#000000",
  size: 64,
};

const FONT_STACK = 'Impact, "Arial Black", "Segoe UI Black", system-ui, sans-serif';

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

export function hasText(t: TextOptions): boolean {
  return t.top.trim() !== "" || t.bottom.trim() !== "";
}

/**
 * Desenha o texto num canvas transparente de 512x512. Renderizar no navegador
 * (em vez do drawtext do ffmpeg) evita embutir fontes e suporta emoji.
 */
export function drawTextCanvas(t: TextOptions): HTMLCanvasElement {
  const S = STICKER.size;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.font = `${t.size}px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.fillStyle = t.color;
  ctx.strokeStyle = t.stroke;
  ctx.lineWidth = Math.max(2, t.size / 8);
  const lineHeight = t.size * 1.1;
  const margin = 16;
  const maxWidth = S - margin * 2;

  const draw = (lines: string[], y0: number) => {
    lines.forEach((line, i) => {
      const y = y0 + i * lineHeight;
      ctx.strokeText(line, S / 2, y, maxWidth);
      ctx.fillText(line, S / 2, y, maxWidth);
    });
  };

  if (t.top.trim()) {
    ctx.textBaseline = "top";
    draw(wrap(ctx, t.top.trim(), maxWidth), margin);
  }
  if (t.bottom.trim()) {
    ctx.textBaseline = "bottom";
    const lines = wrap(ctx, t.bottom.trim(), maxWidth);
    draw(lines, S - margin - (lines.length - 1) * lineHeight);
  }
  return canvas;
}

export async function renderTextPng(t: TextOptions): Promise<Uint8Array> {
  const canvas = drawTextCanvas(t);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("Falha ao renderizar o texto.");
  return new Uint8Array(await blob.arrayBuffer());
}
