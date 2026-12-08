/**
 * Conexão com o WhatsApp (Baileys) e envio de figurinha com som.
 *
 * ⚠️ Baileys é um cliente NÃO oficial: viola os termos do WhatsApp e o número
 * conectado pode ser banido. Use um número dedicado.
 */
import { join } from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  generateMessageIDV2,
  jidNormalizedUser,
  prepareWAMessageMedia,
  proto,
  useMultiFileAuthState,
  type WASocket,
} from "baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { SIZE, type SoundSticker } from "./convert.js";

export const DATA = join(process.cwd(), "data");

export interface ConnectOptions {
  /** Mostra o QR no terminal se a sessão ainda não estiver conectada. */
  allowQr?: boolean;
  /** Reconecta sozinho quando a conexão cai. */
  keepAlive?: boolean;
  onStatus?: (status: "connecting" | "open" | "closed" | "qr", detail?: string) => void;
}

/** Abre a sessão salva em data/auth. Resolve quando a conexão abre. */
export function connect(opts: ConnectOptions = {}): Promise<{ sock: () => WASocket }> {
  let current: WASocket;
  let resolved = false;
  return new Promise((resolve, reject) => {
    const start = async () => {
      opts.onStatus?.("connecting");
      const { state, saveCreds } = await useMultiFileAuthState(join(DATA, "auth"));
      if (!state.creds.me && !opts.allowQr) {
        reject(new Error("Nenhuma sessão conectada. Rode `npm run capture` (ou `npm run server`) e escaneie o QR."));
        return;
      }
      current = makeWASocket({
        auth: state,
        browser: Browsers.windows("Desktop"),
        logger: pino({ level: "warn" }),
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });
      current.ev.on("creds.update", saveCreds);
      current.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
        if (qr && opts.allowQr) {
          opts.onStatus?.("qr");
          console.log("\nEscaneie no celular: WhatsApp > Aparelhos conectados > Conectar um aparelho\n");
          qrcode.generate(qr, { small: true });
        }
        if (connection === "open") {
          opts.onStatus?.("open", current.user?.id);
          if (!resolved) {
            resolved = true;
            resolve({ sock: () => current });
          }
        }
        if (connection === "close") {
          const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
          opts.onStatus?.("closed", String(code ?? ""));
          const fatal = code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced;
          if (opts.keepAlive && !fatal) {
            setTimeout(() => void start(), 2000);
          } else if (!resolved) {
            reject(lastDisconnect?.error ?? new Error("Conexão fechada."));
          }
        }
      });
    };
    void start().catch(reject);
  });
}

/**
 * Resolve o destino: "me" = conversa "Você" da conta conectada; senão um número
 * com DDI (ex.: 5511999998888). Usa onWhatsApp para acertar o JID (ex.: o 9º
 * dígito de números brasileiros).
 */
export async function resolveRecipient(sock: WASocket, to: string): Promise<string> {
  if (to === "me") return jidNormalizedUser(sock.user!.id);
  const digits = to.replace(/\D/g, "");
  if (digits.length < 10) throw new Error("Número inválido. Use DDI + DDD + número, ex.: 5511999998888.");
  const [res] = (await sock.onWhatsApp(digits)) ?? [];
  if (!res?.exists) throw new Error("Esse número não tem WhatsApp.");
  return res.jid;
}

/** Envia no formato capturado de uma figurinha com som real. */
export async function sendSoundSticker(sock: WASocket, jid: string, s: SoundSticker): Promise<string> {
  const upload = { upload: sock.waUploadToServer };
  const { stickerMessage } = await prepareWAMessageMedia({ sticker: s.webp, isAnimated: true }, upload);
  const { audioMessage } = await prepareWAMessageMedia(
    { audio: s.ogg, mimetype: "audio/ogg; codecs=opus", seconds: s.seconds, ptt: false },
    upload,
  );
  if (!stickerMessage || !audioMessage) throw new Error("Falha no upload das mídias.");
  const message = proto.Message.fromObject({
    audioStickerMessage: {
      message: {
        stickerMessage: { ...stickerMessage, width: SIZE, height: SIZE, isAnimated: true, audioMessage },
      },
    },
  });
  return sock.relayMessage(jid, message, { messageId: generateMessageIDV2(sock.user?.id) });
}
