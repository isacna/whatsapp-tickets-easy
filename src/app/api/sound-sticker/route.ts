/**
 * Ponte entre o app e o robô (pasta bot/): o navegador manda o MP4 aqui e esta
 * rota repassa ao serviço do robô, que converte e envia a figurinha com som pelo
 * WhatsApp. O BOT_TOKEN fica só no servidor.
 *
 *   GET  → { configured, connected }
 *   POST → multipart: video (arquivo), to ("me" ou número com DDI)
 */

const MAX_BYTES = 30 * 1024 * 1024;

function config(): { url: string; token: string } | null {
  const url = process.env.BOT_URL;
  const token = process.env.BOT_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export async function GET() {
  const cfg = config();
  if (!cfg) return Response.json({ configured: false, connected: false });
  try {
    const res = await fetch(`${cfg.url}/status`, {
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    const body = (await res.json()) as { connected?: boolean };
    return Response.json({ configured: true, connected: res.ok && body.connected === true });
  } catch {
    return Response.json({ configured: true, connected: false });
  }
}

export async function POST(request: Request) {
  const cfg = config();
  if (!cfg) {
    return Response.json({ error: "O robô não está configurado (BOT_URL/BOT_TOKEN)." }, { status: 503 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Envio inválido." }, { status: 400 });
  }
  const video = form.get("video");
  const toRaw = String(form.get("to") ?? "").trim();
  const to = toRaw === "" || toRaw === "me" ? "me" : toRaw.replace(/\D/g, "");
  if (!(video instanceof File) || video.size === 0) {
    return Response.json({ error: "Gere o vídeo antes de enviar." }, { status: 400 });
  }
  if (video.size > MAX_BYTES) return Response.json({ error: "Vídeo grande demais (máx. 30 MB)." }, { status: 413 });
  if (to !== "me" && (to.length < 12 || to.length > 15)) {
    return Response.json({ error: "Número inválido. Use DDI + DDD + número, ex.: 5511999998888." }, { status: 400 });
  }

  try {
    const res = await fetch(`${cfg.url}/sound-sticker?to=${encodeURIComponent(to)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": video.type || "video/mp4" },
      body: Buffer.from(await video.arrayBuffer()),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; seconds?: number };
    if (!res.ok) return Response.json({ error: body.error ?? `Erro ${res.status} no robô.` }, { status: res.status });
    return Response.json({ ok: true, seconds: body.seconds });
  } catch {
    return Response.json({ error: "Não foi possível falar com o robô. Ele está rodando?" }, { status: 502 });
  }
}
