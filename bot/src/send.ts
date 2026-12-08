/**
 * CLI: envia uma figurinha com som a partir de um vídeo.
 *
 *   npm run send -- <video.mp4> [me|5511999998888] [--audio arquivo] [--start s] [--secs s] [--dry]
 *
 * "me" (padrão) = conversa "Você" da conta conectada. Usa a sessão de data/auth.
 * Feche o `npm run capture`/`npm run server` antes: duas conexões se derrubam.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { videoToSoundSticker } from "./convert.js";
import { connect, DATA, resolveRecipient, sendSoundSticker } from "./whatsapp.js";

function parseArgs(argv: string[]) {
  const pos: string[] = [];
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry") opts.dry = "1";
    else if (argv[i].startsWith("--")) opts[argv[i].slice(2)] = argv[++i] ?? "";
    else pos.push(argv[i]);
  }
  if (!pos[0]) {
    console.log("Uso: npm run send -- <video.mp4> [me|5511999998888] [--audio arquivo] [--start s] [--secs s] [--dry]");
    process.exit(1);
  }
  return {
    video: pos[0],
    to: pos[1] ?? "me",
    audio: opts.audio ?? null,
    start: Number(opts.start ?? 0),
    secs: opts.secs ? Number(opts.secs) : undefined,
    dry: opts.dry === "1",
  };
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  console.log(`1) Convertendo ${a.video}`);
  const sticker = await videoToSoundSticker({ ...a, log: (m) => console.log(`   ${m}`) });
  if (a.dry) {
    const out = join(DATA, "dry");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "sticker.webp"), sticker.webp);
    writeFileSync(join(out, "audio.ogg"), sticker.ogg);
    console.log(`--dry: arquivos salvos em ${out} (nada foi enviado)`);
    return;
  }
  console.log("2) Conectando...");
  const { sock } = await connect();
  const jid = await resolveRecipient(sock(), a.to);
  console.log(`3) Enviando para ${a.to === "me" ? "você mesmo" : a.to}`);
  const id = await sendSoundSticker(sock(), jid, sticker);
  console.log(`✅ Enviada (id ${id}).`);
  await new Promise((r) => setTimeout(r, 4000)); // tempo para o ack do servidor
  sock().end(undefined);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌", err instanceof Error ? err.message : err);
    process.exit(1);
  });
