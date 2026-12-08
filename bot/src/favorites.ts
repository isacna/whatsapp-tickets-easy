/**
 * Investigação: como o WhatsApp sincroniza FIGURINHAS FAVORITAS entre aparelhos.
 * O protocolo tem SyncActionValue.stickerAction com um campo `audio` (StickerAudio);
 * se dermos para gravar um favorito com áudio, a figurinha com som aparece nos
 * favoritos sem precisar enviar mensagem.
 *
 *   npm run favorites
 *
 * 1. Baixa de novo (só a cópia local) o estado de sincronização e grava cada
 *    favorito de figurinha encontrado em data/favorites/.
 * 2. Continua escutando: favorite/desfavorite uma figurinha no celular para
 *    capturar a mudança ao vivo. Ctrl+C para sair.
 *
 * Só lê. Por privacidade, grava apenas registros de figurinha (stickerAction);
 * contatos, conversas etc. que passam pela sincronização são ignorados.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import makeWASocket, {
  ALL_WA_PATCH_NAMES,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  type WAPatchName,
} from "baileys";
import type { ILogger } from "baileys/lib/Utils/logger.js";
import pino from "pino";
import { DATA } from "./whatsapp.js";

const OUT = join(DATA, "favorites");
mkdirSync(OUT, { recursive: true });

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

let collection: string | null = null;
let count = 0;
/** Diagnóstico: só os NOMES dos tipos de registro vistos, por coleção (sem conteúdo). */
const seen = new Map<string, number>();
const msgs = new Map<string, number>();

interface Mutation {
  syncAction?: { syncAction?: { value?: { stickerAction?: Record<string, unknown> } } };
  id?: unknown;
}

function onUnprocessable(obj: Mutation): void {
  const data = obj.syncAction as { syncAction?: Record<string, unknown>; index?: string[] } | undefined;
  const value = data?.syncAction?.value as { stickerAction?: Record<string, unknown> } | undefined;
  if (!value?.stickerAction) return;
  count++;
  const sa = value.stickerAction;
  const file = join(OUT, `${Date.now()}-${count}.json`);
  writeFileSync(file, toJson({ collection, index: data?.index, syncActionData: data?.syncAction }));
  console.log(
    `⭐ favorito #${count} (coleção ${collection}) índice=${JSON.stringify(data?.index?.slice(0, 1))} ` +
      `favorito=${String(sa.isFavorite)} animada=${sa.mimetype ?? "?"} áudio=${sa.audio ? "SIM 🔊" : "não"}`,
  );
}

/** Logger próprio (interface ILogger do Baileys): inspeciona cada registro, inclusive dos loggers filhos. */
function inspect(obj: unknown, msg?: string): void {
  if (process.env.FAV_DEBUG) {
    const m = (typeof msg === "string" ? msg : typeof obj === "string" ? obj : "?").slice(0, 60);
    msgs.set(m, (msgs.get(m) ?? 0) + 1);
  }
  if (!obj || typeof obj !== "object") return;
  const o = obj as Mutation;
  if (msg === "unprocessable update") onUnprocessable(o);
  if (msg === "processing sync action") {
    const v = (o.syncAction as { syncAction?: { value?: Record<string, unknown> } })?.syncAction?.value ?? {};
    for (const k of Object.keys(v).filter((k) => v[k] != null && k !== "timestamp")) {
      const key = `${collection}:${k}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
}
const base = pino({ level: "warn" });
function makeLogger(): ILogger {
  return {
    level: "trace",
    child: () => makeLogger(),
    trace: (o, m) => inspect(o, m),
    debug: (o, m) => inspect(o, m),
    info: (o, m) => inspect(o, m),
    warn: (o, m) => {
      inspect(o, m);
      base.warn(o as object, m);
    },
    error: (o, m) => {
      inspect(o, m);
      base.error(o as object, m);
    },
  };
}
const logger = makeLogger();

async function main(firstRun = true): Promise<void> {
  const { state, saveCreds } = await useMultiFileAuthState(join(DATA, "auth"));
  if (!state.creds.me) throw new Error("Nenhuma sessão. Rode `npm run capture` e escaneie o QR primeiro.");

  // Descobre de qual coleção vem cada mutação: o Baileys lê a versão da coleção ao sincronizá-la.
  const keys = state.keys;
  const wrappedKeys: typeof keys = {
    ...keys,
    get: async (type, ids) => {
      if (type === "app-state-sync-version" && ids.length === 1) collection = ids[0];
      return keys.get(type, ids);
    },
    set: (data) => keys.set(data),
  };

  const sock = makeWASocket({
    auth: { creds: state.creds, keys: wrappedKeys },
    browser: Browsers.windows("Desktop"),
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (connection === "close") {
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
      const fatal = code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced;
      console.log(`${new Date().toLocaleTimeString()} conexão fechada (${code ?? "?"})${fatal ? "." : ", reconectando..."}`);
      if (fatal) process.exit(1);
      setTimeout(() => void main(false), 2000);
      return;
    }
    if (connection !== "open") return;
    if (!firstRun) {
      console.log(`${new Date().toLocaleTimeString()} reconectado, escutando.`);
      return;
    }
    console.log("✅ Conectado. Baixando de novo o estado de sincronização (só a cópia local)...");
    try {
      // Zera a cópia local para receber o snapshot completo, com todos os favoritos atuais.
      const reset: Record<string, null> = {};
      for (const name of ALL_WA_PATCH_NAMES) reset[name] = null;
      await keys.set({ "app-state-sync-version": reset as never });
      await sock.resyncAppState(ALL_WA_PATCH_NAMES as unknown as WAPatchName[], true);
      console.log(`\nSnapshot lido: ${count} registro(s) de figurinha favorita salvos em ${OUT}`);
      console.log("Tipos de registro vistos (coleção:tipo = quantidade):");
      for (const [k, n] of [...seen].sort()) console.log(`   ${k} = ${n}`);
      if (process.env.FAV_DEBUG) {
        for (const [k, n] of [...msgs].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`   log "${k}" x${n}`);
      }
    } catch (err) {
      console.log("Falha ao sincronizar:", (err as Error).message);
    }
    console.log("Continuo escutando: favorite ou desfavorite uma figurinha no celular. Ctrl+C para sair.");
  });
}

main().catch((err) => {
  console.error("❌", err instanceof Error ? err.message : err);
  process.exit(1);
});
