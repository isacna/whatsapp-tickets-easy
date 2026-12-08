// Copia o ffmpeg.wasm (core + classes ESM) para public/ffmpeg, servido como arquivo estático.
// Assim o bundler do Next não precisa processar o worker nem o .wasm.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";


const nm = join(process.cwd(), "node_modules", "@ffmpeg");
const out = join(process.cwd(), "public", "ffmpeg");
mkdirSync(out, { recursive: true });

const ffmpegEsm = join(join(nm, "ffmpeg"), "dist", "esm");
for (const f of readdirSync(ffmpegEsm)) {
  if (f.endsWith(".js")) cpSync(join(ffmpegEsm, f), join(out, f));
}

const coreEsm = join(join(nm, "core"), "dist", "esm");
for (const f of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) cpSync(join(coreEsm, f), join(out, f));

console.log("ffmpeg.wasm copiado para public/ffmpeg");
