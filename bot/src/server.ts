/**
 * Serviço do robô: mantém a sessão do WhatsApp aberta e expõe uma API HTTP para
 * o app web enviar figurinhas com som.
 *
 *   GET  /status                       → { connected, account }
 *   POST /sound-sticker?to=me|5511...  → corpo = vídeo (MP4/WebM/MOV, até 30 MB)
 *
 * Toda chamada exige "Authorization: Bearer <BOT_TOKEN>".
 *
 * Variáveis (arquivo bot/.env ou ambiente):
 *   BOT_TOKEN        obrigatório; segredo compartilhado com o app (BOT_TOKEN no .env.local do Next)
 *   PORT             padrão 3333 (HOST padrão 127.0.0.1; use 0.0.0.0 em servidor/container)
 *   ALLOWED_NUMBERS  números liberados, separados por vírgula (ex.: 5511999998888).
 *                    "me" (a própria conta) é sempre liberado. "*" libera qualquer número
 *                    (não recomendado: envio para desconhecidos aumenta o risco de banimento).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { tempFile, videoToSoundSticker } from "./convert.js";
import { connect, resolveRecipient, sendSoundSticker } from "./whatsapp.js";

try {
  process.loadEnvFile(".env");
} catch {
  /* sem .env: usa só o ambiente */
}

const PORT = Number(process.env.PORT ?? 3333);
const TOKEN = process.env.BOT_TOKEN ?? "";
const ALLOWED = (process.env.ALLOWED_NUMBERS ?? "")
  .split(",")
  .map((s) => s.replace(/\D/g, "") || s.trim())
  .filter(Boolean);
const MAX_BODY = 30 * 1024 * 1024;
const MAX_PER_MINUTE = 10;

if (TOKEN.length < 16) {
  console.error("Defina BOT_TOKEN (16+ caracteres) em bot/.env. Ex.: BOT_TOKEN=" + crypto.randomUUID());
  process.exit(1);
}

let status: { connected: boolean; account: string | null } = { connected: false, account: null };
const { sock } = await connect({
  allowQr: true,
  keepAlive: true,
  onStatus: (s, detail) => {
    if (s === "open") status = { connected: true, account: detail?.split(":")[0].split("@")[0] ?? null };
    if (s === "closed") {
      status = { ...status, connected: false };
      if (detail === "401" || detail === "440") {
        console.error(detail === "401" ? "Sessão desconectada no celular. Apague data/auth e conecte de novo." : "Sessão aberta em outro processo.");
        process.exit(1);
      }
    }
  },
});
console.log(`✅ WhatsApp conectado. API em http://localhost:${PORT}`);

function authorized(req: IncomingMessage): boolean {
  const got = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    total += (c as Buffer).length;
    if (total > MAX_BODY) throw Object.assign(new Error("Vídeo grande demais (máx. 30 MB)."), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

// Um envio por vez e no máximo MAX_PER_MINUTE por minuto.
let queue: Promise<unknown> = Promise.resolve();
const recent: number[] = [];

function isAllowed(to: string, jid: string): boolean {
  if (to === "me" || ALLOWED.includes("*")) return true;
  const digits = to.replace(/\D/g, "");
  const jidUser = jid.split("@")[0];
  return ALLOWED.includes(digits) || ALLOWED.includes(jidUser);
}

async function handleSend(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const to = (url.searchParams.get("to") ?? "me").trim() || "me";
  const now = Date.now();
  while (recent.length && now - recent[0] > 60_000) recent.shift();
  if (recent.length >= MAX_PER_MINUTE) return json(res, 429, { error: "Muitos envios. Aguarde um minuto." });
  if (!status.connected) return json(res, 503, { error: "O robô está desconectado do WhatsApp." });

  const body = await readBody(req);
  if (body.length < 1000) return json(res, 400, { error: "Envie o vídeo no corpo da requisição." });

  const job = queue.then(async () => {
    const s = sock();
    const jid = await resolveRecipient(s, to);
    if (!isAllowed(to, jid)) {
      throw Object.assign(new Error("Número não liberado no robô (ALLOWED_NUMBERS)."), { status: 403 });
    }
    const file = tempFile(body, "mp4");
    try {
      const sticker = await videoToSoundSticker({ video: file.path });
      recent.push(Date.now());
      const id = await sendSoundSticker(s, jid, sticker);
      console.log(`→ figurinha com som enviada (${to === "me" ? "você" : "número liberado"}), id ${id}`);
      return { id, seconds: sticker.seconds, webpBytes: sticker.webp.length };
    } finally {
      file.cleanup();
    }
  });
  queue = job.catch(() => undefined);
  json(res, 200, { ok: true, ...(await job) });
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (!authorized(req)) return json(res, 401, { error: "Não autorizado." });
    if (req.method === "GET" && url.pathname === "/status") return json(res, 200, status);
    if (req.method === "POST" && url.pathname === "/sound-sticker") return await handleSend(req, res, url);
    json(res, 404, { error: "Rota não encontrada." });
  } catch (err) {
    const e = err as Error & { status?: number };
    console.error("Erro:", e.message);
    if (!res.headersSent) json(res, e.status ?? 500, { error: e.message });
  }
}).listen(PORT, process.env.HOST ?? "127.0.0.1");
