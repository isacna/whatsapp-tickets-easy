import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { NextRequest } from "next/server";

/**
 * Baixa uma mídia (imagem, GIF, WebP ou vídeo) a partir de um link e a devolve
 * para o navegador, contornando CORS. Se o link for uma página HTML, usa a
 * mídia declarada nas meta tags (og:video / og:image).
 */

const MAX_BYTES = 60 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 20_000;
const MEDIA = /^(image|video)\//;

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIP(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIPv4(ip);
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  // Forma hexadecimal do IPv4 mapeado (ex.: ::ffff:7f00:1, como o parser de URL normaliza).
  const hex = v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return isPrivateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // NAT64, 6to4 e IPv4-compatível podem embutir endereços internos: bloqueia por segurança.
  if (v6.startsWith("64:ff9b:") || v6.startsWith("2002:") || /^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(v6)) {
    return true;
  }
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe80") ||
    v6.startsWith("ff")
  );
}

async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "Link inválido.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, "Use um link http ou https.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0) throw new HttpError(400, "Não foi possível resolver o endereço.");
  if (addrs.some((a) => isPrivateIP(a.address))) {
    throw new HttpError(400, "Endereços de rede interna não são permitidos.");
  }
  return url;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function fetchPublic(start: string, signal: AbortSignal): Promise<Response> {
  let current = start;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const url = await assertPublicUrl(current);
    const res = await fetch(url, {
      redirect: "manual",
      signal,
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; StickerStudio/1.0)",
        accept: "image/*,video/*,text/html;q=0.8,*/*;q=0.5",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new HttpError(502, "Redirecionamento sem destino.");
      current = new URL(loc, url).href;
      continue;
    }
    if (!res.ok) throw new HttpError(502, `O site respondeu ${res.status}.`);
    return res;
  }
  throw new HttpError(502, "Redirecionamentos demais.");
}

function findMetaMedia(html: string, base: string): string | null {
  const keys = [
    "og:video:secure_url",
    "og:video:url",
    "og:video",
    "twitter:player:stream",
    "og:image:secure_url",
    "og:image",
    "twitter:image",
  ];
  const metas = [...html.matchAll(/<meta\s+[^>]*>/gi)].map((m) => m[0]);
  const attr = (tag: string, name: string) =>
    tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
  for (const key of keys) {
    for (const tag of metas) {
      const k = attr(tag, "property") ?? attr(tag, "name");
      const v = attr(tag, "content");
      if (k?.toLowerCase() === key && v) {
        try {
          return new URL(v.replace(/&amp;/g, "&"), base).href;
        } catch {
          /* ignora */
        }
      }
    }
  }
  return null;
}

async function readLimited(res: Response, max: number): Promise<Uint8Array> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > max) throw new HttpError(413, "Arquivo grande demais (máx. 60 MB).");
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new HttpError(413, "Arquivo grande demais (máx. 60 MB).");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export async function GET(request: NextRequest) {
  const target = request.nextUrl.searchParams.get("url");
  if (!target) return Response.json({ error: "Informe o parâmetro url." }, { status: 400 });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let res = await fetchPublic(target, controller.signal);
    let type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();

    if (type === "text/html" || type === "application/xhtml+xml") {
      const html = new TextDecoder().decode(await readLimited(res, 2 * 1024 * 1024));
      const media = findMetaMedia(html, res.url || target);
      if (!media) {
        throw new HttpError(415, "A página não indica nenhuma imagem ou vídeo. Use o link direto do arquivo.");
      }
      res = await fetchPublic(media, controller.signal);
      type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    }

    if (!MEDIA.test(type)) {
      throw new HttpError(415, `Tipo de arquivo não suportado (${type || "desconhecido"}).`);
    }
    const body = await readLimited(res, MAX_BYTES);
    const rawName = new URL(res.url || target).pathname.split("/").pop() || "midia";
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      /* mantém o nome original */
    }
    return new Response(body as BodyInit, {
      headers: {
        "content-type": type,
        "x-file-name": encodeURIComponent(name),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof HttpError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    if (controller.signal.aborted) {
      return Response.json({ error: "Tempo esgotado ao baixar o arquivo." }, { status: 504 });
    }
    return Response.json({ error: "Não foi possível baixar o arquivo." }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
