/**
 * Investigação: captura figurinhas (com ou sem som) recebidas por uma conta de
 * WhatsApp conectada como "aparelho conectado", para descobrir a estrutura da
 * mensagem de figurinha com som (audioStickerMessage).
 *
 * Só ESCUTA: não envia nada. Por privacidade, só grava mensagens que contenham
 * figurinha; textos, fotos etc. são ignorados e nunca gravados.
 *
 * Uso: npm run capture   → escaneie o QR (WhatsApp > Aparelhos conectados)
 * Saída: data/captures/<id>/message.json + mídias baixadas (.webp, .opus, ...)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadContentFromMessage,
  useMultiFileAuthState,
  type WAMessage,
} from "baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";

const DATA = join(process.cwd(), "data");
const CAPTURES = join(DATA, "captures");
mkdirSync(CAPTURES, { recursive: true });

type MediaType = "sticker" | "audio" | "video" | "image" | "document";

interface MediaRef {
  path: string;
  node: Record<string, unknown>;
  mimetype: string;
}

/** Procura recursivamente qualquer chave com "sticker" no nome. */
function hasSticker(obj: unknown, depth = 0): boolean {
  if (!obj || typeof obj !== "object" || depth > 8) return false;
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    if (/sticker/i.test(k)) return true;
    if (typeof v === "object" && !(v instanceof Uint8Array) && hasSticker(v, depth + 1)) return true;
  }
  return false;
}

/** Encontra todos os nós de mídia (têm mediaKey + directPath/url). */
function findMedia(obj: unknown, path = "message", out: MediaRef[] = []): MediaRef[] {
  if (!obj || typeof obj !== "object" || obj instanceof Uint8Array) return out;
  const node = obj as Record<string, unknown>;
  if (node.mediaKey && (node.directPath || node.url)) {
    out.push({ path, node, mimetype: String(node.mimetype ?? "") });
  }
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === "object" && !(v instanceof Uint8Array)) findMedia(v, `${path}.${k}`, out);
  }
  return out;
}

function mediaTypeFor(ref: MediaRef): MediaType {
  const m = ref.mimetype;
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m === "image/webp" || /sticker/i.test(ref.path)) return "sticker";
  if (m.startsWith("image/")) return "image";
  return "document";
}

function extFor(mimetype: string): string {
  const base = mimetype.split(";")[0].trim();
  const map: Record<string, string> = {
    "image/webp": "webp",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/mpeg": "mp3",
    "audio/aac": "aac",
    "video/mp4": "mp4",
    "image/jpeg": "jpg",
    "image/png": "png",
  };
  return map[base] ?? "bin";
}

/** JSON legível: bytes viram base64, Long vira string. */
function toJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_k, v) => {
      if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString("base64"), length: v.length };
      if (v && typeof v === "object" && "low" in v && "high" in v && "unsigned" in v) return String(v);
      if (typeof v === "bigint") return v.toString();
      return v;
    },
    2,
  );
}

async function capture(msg: WAMessage): Promise<void> {
  if (!msg.message || !hasSticker(msg.message)) return;
  const id = `${Date.now()}-${msg.key.id ?? "sem-id"}`;
  const dir = join(CAPTURES, id);
  mkdirSync(dir, { recursive: true });
  const keys = Object.keys(msg.message).filter((k) => (msg.message as Record<string, unknown>)[k] != null);
  console.log(`\n📥 Figurinha capturada (${id})\n   chaves da mensagem: ${keys.join(", ")}`);

  // Só a parte relevante; sem o texto de outras mensagens.
  writeFileSync(
    join(dir, "message.json"),
    toJson({ key: msg.key, messageTimestamp: msg.messageTimestamp, message: msg.message }),
  );

  for (const [i, ref] of findMedia(msg.message).entries()) {
    const type = mediaTypeFor(ref);
    try {
      const stream = await downloadContentFromMessage(
        ref.node as Parameters<typeof downloadContentFromMessage>[0],
        type,
      );
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      const file = `${i}-${type}.${extFor(ref.mimetype)}`;
      writeFileSync(join(dir, file), Buffer.concat(chunks));
      console.log(`   mídia ${ref.path} (${ref.mimetype || "?"}) → ${file}`);
    } catch (err) {
      console.log(`   ⚠ não consegui baixar ${ref.path}: ${(err as Error).message}`);
    }
  }
  console.log(`   salvo em ${dir}`);
}

async function start(): Promise<void> {
  const { state, saveCreds } = await useMultiFileAuthState(join(DATA, "auth"));
  const sock = makeWASocket({
    auth: state,
    browser: Browsers.windows("Desktop"),
    logger: pino({ level: "warn" }),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log("\nEscaneie no celular: WhatsApp > Aparelhos conectados > Conectar um aparelho\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      console.log("\n✅ Conectado. Envie (ou encaminhe) uma figurinha COM SOM para este número.");
      console.log("   Dica: encaminhar para você mesmo (conversa 'Você') também funciona.\n");
    }
    if (connection === "close") {
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log("Sessão encerrada. Apague bot/data/auth para conectar de novo.");
        process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced) {
        // Outro script (ex.: npm run send) abriu a mesma sessão: não brigar por ela.
        console.log("Sessão aberta em outro processo (ex.: npm run send). Encerrando a captura.");
        process.exit(0);
      }
      console.log("Conexão caiu, reconectando...");
      void start();
    }
  });
  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const m of messages) {
      try {
        await capture(m);
      } catch (err) {
        console.log("Erro ao capturar:", (err as Error).message);
      }
    }
  });
}

void start();
