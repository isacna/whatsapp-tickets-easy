"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFFmpeg } from "@/lib/ffmpeg";
import { formatBytes, SOUND_STICKER, STICKER } from "@/lib/limits";
import {
  makeAudioOnly,
  makeSoundVideo,
  makeSticker,
  outputDuration,
  prepareSource,
  type AudioOptions,
  type EditOptions,
  type Source,
  type StickerResult,
} from "@/lib/pipeline";
import { DEFAULT_TEXT, drawTextCanvas, hasText } from "@/lib/text-overlay";

interface Output {
  url: string;
  size: number;
  name: string;
}

interface StickerOutput extends Output {
  result: StickerResult;
}

const DEFAULT_EDIT: EditOptions = {
  start: 0,
  end: 0,
  speed: 1,
  fps: 15,
  fit: "contain",
  background: null,
  text: DEFAULT_TEXT,
  imageDurationSec: 3,
};

const DEFAULT_AUDIO: AudioOptions = { mode: "original", file: null, fileStart: 0, volume: 1 };

function blobUrl(bytes: Uint8Array, type: string): string {
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export default function StickerStudio() {
  const [engine, setEngine] = useState<"loading" | "ready" | "error">("loading");
  const [source, setSource] = useState<Source | null>(null);
  const [edit, setEdit] = useState<EditOptions>(DEFAULT_EDIT);
  const [audio, setAudio] = useState<AudioOptions>(DEFAULT_AUDIO);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [sticker, setSticker] = useState<StickerOutput | null>(null);
  const [video, setVideo] = useState<Output | null>(null);
  const [audioOut, setAudioOut] = useState<Output | null>(null);
  const [gallery, setGallery] = useState<StickerOutput[]>([]);
  const [dragging, setDragging] = useState(false);
  const [bot, setBot] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [phone, setPhone] = useState("");
  const [botResult, setBotResult] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    fetch("/api/sound-sticker", { cache: "no-store" })
      .then((r) => r.json())
      .then(setBot)
      .catch(() => setBot({ configured: false, connected: false }));
    // Lido após a hidratação (a página é pré-renderizada sem localStorage).
    void Promise.resolve().then(() => {
      try {
        setPhone(localStorage.getItem("sticker-phone") ?? "");
      } catch {
        /* sem storage */
      }
    });
  }, []);

  useEffect(() => {
    getFFmpeg()
      .then(() => setEngine("ready"))
      .catch(() => setEngine("error"));
  }, []);

  const onProgress = useCallback((ratio: number, status: string) => {
    setProgress(ratio);
    setBusy(status);
  }, []);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    setError(null);
    setBusy(label);
    setProgress(0);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      setProgress(0);
    }
  }, []);

  const loadBlob = useCallback(
    (blob: Blob, name: string) =>
      run("Lendo o arquivo", async () => {
        const src = await prepareSource(blob, name);
        setSource((old) => {
          if (old) URL.revokeObjectURL(old.previewUrl);
          return src;
        });
        const end = src.kind === "image" ? 0 : Math.min(src.durationSec, STICKER.maxDurationSec);
        setEdit((e) => ({ ...e, start: 0, end, speed: 1 }));
        setAudio((a) => ({ ...a, mode: src.hasAudio ? "original" : a.file ? "file" : "none" }));
        setSticker(null);
        setVideo(null);
        setAudioOut(null);
      }),
    [run],
  );

  const onFiles = (files: FileList | null) => {
    const f = files?.[0];
    if (f) void loadBlob(f, f.name);
  };

  const onLink = () =>
    run("Baixando do link", async () => {
      const res = await fetch(`/api/fetch-media?url=${encodeURIComponent(link.trim())}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Erro ${res.status} ao baixar.`);
      }
      const blob = await res.blob();
      const name = decodeURIComponent(res.headers.get("x-file-name") ?? "midia");
      await loadBlob(blob, name);
    });

  // Pré-visualização em loop do trecho escolhido.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || source?.kind !== "video") return;
    v.playbackRate = edit.speed;
    if (v.currentTime < edit.start || v.currentTime > edit.end) v.currentTime = edit.start;
    const onTime = () => {
      if (v.currentTime >= edit.end || v.currentTime < edit.start) v.currentTime = edit.start;
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [source, edit.start, edit.end, edit.speed]);

  const textPreview = useMemo(() => {
    if (typeof document === "undefined" || !hasText(edit.text)) return null;
    return drawTextCanvas(edit.text).toDataURL();
  }, [edit.text]);

  const duration = source ? outputDuration(source, edit) : 0;
  const tooLong = source && source.kind !== "image" && duration > STICKER.maxDurationSec;
  const disabled = !!busy || engine !== "ready" || !source;

  const generateSticker = () =>
    run("Gerando figurinha", async () => {
      if (!source) return;
      const result = await makeSticker(source, edit, onProgress);
      const out: StickerOutput = {
        url: blobUrl(result.bytes, "image/webp"),
        size: result.bytes.length,
        name: `figurinha-${stamp()}.webp`,
        result,
      };
      setSticker(out);
      setGallery((g) => [out, ...g].slice(0, 30));
    });

  const generateSound = () =>
    run("Gerando vídeo com som", async () => {
      if (!source) return;
      const mp4 = await makeSoundVideo(source, edit, audio, onProgress);
      setVideo((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return { url: blobUrl(mp4, "video/mp4"), size: mp4.length, name: `figurinha-som-${stamp()}.mp4` };
      });
      const m4a = audio.mode === "none" ? null : await makeAudioOnly(source, edit, audio, onProgress);
      setAudioOut((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return m4a ? { url: blobUrl(m4a, "audio/mp4"), size: m4a.length, name: `som-${stamp()}.m4a` } : null;
      });
    });

  const sendViaBot = () =>
    run("Enviando pelo WhatsApp", async () => {
      if (!video) return;
      setBotResult(null);
      try {
        localStorage.setItem("sticker-phone", phone);
      } catch {
        /* sem storage */
      }
      const form = new FormData();
      form.append("video", await (await fetch(video.url)).blob(), video.name);
      form.append("to", phone.trim() || "me");
      const res = await fetch("/api/sound-sticker", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setBotResult(
        res.ok
          ? { ok: true, text: "Enviada! Abra a conversa no WhatsApp, toque na figurinha para ouvir e favorite ⭐ para salvar." }
          : { ok: false, text: body.error ?? `Erro ${res.status}.` },
      );
    });

  const setText = (patch: Partial<EditOptions["text"]>) =>
    setEdit((e) => ({ ...e, text: { ...e.text, ...patch } }));

  const maxEnd = source?.durationSec ?? 0;
  const soundTooLong = duration > SOUND_STICKER.maxSec;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:py-12">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight sm:text-4xl">Figurinhas Fácil</h1>
          <p className="mt-1 max-w-xl text-sm text-muted">
            Baixe, edite e crie figurinhas do WhatsApp (estáticas, animadas e com som). Tudo é processado no
            seu navegador; seus arquivos não vão para nenhum servidor.
          </p>
        </div>
        <EngineBadge state={engine} />
      </header>

      {error && (
        <div role="alert" className="mb-6 whitespace-pre-wrap rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* Coluna esquerda: entrada + preview */}
        <section className="space-y-6">
          <Card title="1. Escolha a mídia">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                onFiles(e.dataTransfer.files);
              }}
              onClick={() => fileInput.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition ${
                dragging ? "border-accent bg-accent/10" : "border-line hover:border-accent/60"
              }`}
            >
              <span className="font-semibold">Arraste um arquivo ou clique para escolher</span>
              <span className="mt-1 text-xs text-muted">Vídeo (MP4, WebM, MOV), GIF, imagem ou figurinha .webp</span>
              <input
                ref={fileInput}
                type="file"
                accept="image/*,video/*,.webp,.gif"
                className="hidden"
                onChange={(e) => {
                  onFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (link.trim()) void onLink();
              }}
            >
              <input
                type="url"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="Ou cole um link de GIF, vídeo ou imagem"
                className="field min-w-0 flex-1"
              />
              <button type="submit" disabled={!!busy || !link.trim()} className="btn">
                Baixar
              </button>
            </form>
            <p className="mt-3 text-xs text-muted">
              Para editar uma figurinha que você recebeu: no Android elas costumam ficar em{" "}
              <code>WhatsApp/Media/WhatsApp Stickers</code>.
            </p>
          </Card>

          <Card title="Pré-visualização">
            <div className="checker relative mx-auto aspect-square w-full max-w-[360px] overflow-hidden rounded-xl">
              {source ? (
                <>
                  <div
                    className="absolute inset-0"
                    style={{ background: edit.background ?? "transparent" }}
                  />
                  {source.kind === "video" ? (
                    <video
                      ref={videoRef}
                      src={source.previewUrl}
                      autoPlay
                      muted
                      playsInline
                      loop
                      className="absolute inset-0 h-full w-full"
                      style={{ objectFit: edit.fit }}
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={source.previewUrl}
                      alt="Mídia escolhida"
                      className="absolute inset-0 h-full w-full"
                      style={{ objectFit: edit.fit }}
                    />
                  )}
                  {textPreview && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={textPreview} alt="" className="pointer-events-none absolute inset-0 h-full w-full" />
                  )}
                </>
              ) : (
                <div className="absolute inset-0 grid place-items-center text-sm text-muted">Nenhuma mídia</div>
              )}
            </div>
            {source && (
              <p className="mt-3 text-center text-xs text-muted">
                {source.name} · {source.kind === "image" ? "imagem" : source.kind === "animated" ? "animação" : "vídeo"}
                {source.width ? ` · ${source.width}×${source.height}` : ""}
                {source.durationSec ? ` · ${source.durationSec.toFixed(1)} s` : ""}
                {source.hasAudio ? " · com áudio" : ""}
              </p>
            )}
          </Card>
        </section>

        {/* Coluna direita: edição + saída */}
        <section className="space-y-6">
          <Card title="2. Edite">
            <fieldset disabled={!source || !!busy} className="space-y-5">
              {source && source.kind !== "image" && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label={`Início: ${edit.start.toFixed(1)} s`}>
                    <input
                      type="range"
                      min={0}
                      max={maxEnd}
                      step={0.1}
                      value={edit.start}
                      onChange={(e) => {
                        const start = Math.min(Number(e.target.value), edit.end - 0.1);
                        setEdit({ ...edit, start: Math.max(0, start) });
                      }}
                    />
                  </Field>
                  <Field label={`Fim: ${edit.end.toFixed(1)} s`}>
                    <input
                      type="range"
                      min={0}
                      max={maxEnd}
                      step={0.1}
                      value={edit.end}
                      onChange={(e) => setEdit({ ...edit, end: Math.max(Number(e.target.value), edit.start + 0.1) })}
                    />
                  </Field>
                  <Field label="Velocidade">
                    <select
                      className="field"
                      value={edit.speed}
                      onChange={(e) => setEdit({ ...edit, speed: Number(e.target.value) })}
                    >
                      {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                        <option key={s} value={s}>
                          {s}×
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Quadros por segundo">
                    <select
                      className="field"
                      value={edit.fps}
                      onChange={(e) => setEdit({ ...edit, fps: Number(e.target.value) })}
                    >
                      {[10, 12, 15, 20, 25, 30].map((f) => (
                        <option key={f} value={f}>
                          {f} fps
                        </option>
                      ))}
                    </select>
                  </Field>
                  <p className={`col-span-2 text-xs ${tooLong ? "text-danger" : "text-muted"}`}>
                    Duração final: {duration.toFixed(1)} s
                    {tooLong ? ` (será cortada em ${STICKER.maxDurationSec} s, o máximo do WhatsApp)` : ""}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <Field label="Enquadramento" group>
                  <div className="flex gap-1">
                    {(
                      [
                        ["contain", "Inteiro"],
                        ["cover", "Preencher"],
                      ] as const
                    ).map(([v, l]) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setEdit({ ...edit, fit: v })}
                        className={`seg ${edit.fit === v ? "seg-on" : ""}`}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="Fundo" group>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEdit({ ...edit, background: null })}
                      className={`seg ${edit.background === null ? "seg-on" : ""}`}
                    >
                      Transparente
                    </button>
                    <input
                      type="color"
                      aria-label="Cor de fundo"
                      value={edit.background ?? "#ffffff"}
                      onChange={(e) => setEdit({ ...edit, background: e.target.value })}
                      className="h-9 w-10 cursor-pointer rounded border border-line bg-transparent"
                    />
                  </div>
                </Field>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Texto em cima">
                    <input className="field" value={edit.text.top} onChange={(e) => setText({ top: e.target.value })} />
                  </Field>
                  <Field label="Texto embaixo">
                    <input
                      className="field"
                      value={edit.text.bottom}
                      onChange={(e) => setText({ bottom: e.target.value })}
                    />
                  </Field>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <label className="flex items-center gap-2">
                    Cor
                    <input
                      type="color"
                      value={edit.text.color}
                      onChange={(e) => setText({ color: e.target.value })}
                      className="h-8 w-9 cursor-pointer rounded border border-line bg-transparent"
                    />
                  </label>
                  <label className="flex items-center gap-2">
                    Contorno
                    <input
                      type="color"
                      value={edit.text.stroke}
                      onChange={(e) => setText({ stroke: e.target.value })}
                      className="h-8 w-9 cursor-pointer rounded border border-line bg-transparent"
                    />
                  </label>
                  <label className="flex flex-1 items-center gap-2">
                    Tamanho
                    <input
                      type="range"
                      min={28}
                      max={120}
                      value={edit.text.size}
                      onChange={(e) => setText({ size: Number(e.target.value) })}
                      className="flex-1"
                    />
                  </label>
                </div>
              </div>
            </fieldset>
          </Card>

          <Card title="3. Figurinha (sem som)">
            <p className="mb-4 text-sm text-muted">
              Gera um WebP {STICKER.size}×{STICKER.size}. Animadas até {STICKER.animatedMaxBytes / 1024} KB e{" "}
              {STICKER.maxDurationSec} s; estáticas até {STICKER.staticMaxBytes / 1024} KB. A qualidade é ajustada
              automaticamente para caber. Dica do WhatsApp: a animação termina no primeiro quadro, então ele deve
              mostrar a figurinha completa.
            </p>
            <button type="button" onClick={generateSticker} disabled={disabled} className="btn btn-primary w-full">
              Gerar figurinha
            </button>
            {sticker && <StickerResultView out={sticker} />}
          </Card>

          <Card title="4. Figurinha com som">
            <p className="mb-4 text-sm text-muted">
              Gere um vídeo curto (até {SOUND_STICKER.maxSec} s) e receba a figurinha com som direto no WhatsApp,
              enviada pelo robô. Funciona mesmo que a sua conta ainda não tenha o botão <b>Adicionar som</b>; basta
              conseguir <i>ouvir</i> figurinhas com som.
            </p>
            <fieldset disabled={!source || !!busy} className="space-y-4">
              <Field label="Áudio" group>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ["original", "Do vídeo"],
                      ["file", "Outro arquivo"],
                      ["none", "Sem som"],
                    ] as const
                  ).map(([v, l]) => (
                    <button
                      key={v}
                      type="button"
                      disabled={v === "original" && !source?.hasAudio}
                      onClick={() => setAudio({ ...audio, mode: v })}
                      className={`seg ${audio.mode === v ? "seg-on" : ""}`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </Field>
              {audio.mode === "file" && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Arquivo de áudio">
                    <input
                      type="file"
                      accept="audio/*,video/*"
                      className="text-sm"
                      onChange={(e) => setAudio({ ...audio, file: e.target.files?.[0] ?? null })}
                    />
                  </Field>
                  <Field label="Começar o áudio em (s)">
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      className="field"
                      value={audio.fileStart}
                      onChange={(e) => setAudio({ ...audio, fileStart: Math.max(0, Number(e.target.value)) })}
                    />
                  </Field>
                </div>
              )}
              {audio.mode !== "none" && (
                <Field label={`Volume: ${Math.round(audio.volume * 100)}%`}>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={audio.volume}
                    onChange={(e) => setAudio({ ...audio, volume: Number(e.target.value) })}
                  />
                </Field>
              )}
              {source?.kind === "image" && (
                <Field label={`Duração do vídeo: ${edit.imageDurationSec} s`}>
                  <input
                    type="range"
                    min={1}
                    max={SOUND_STICKER.maxSec}
                    step={0.5}
                    value={edit.imageDurationSec}
                    onChange={(e) => setEdit({ ...edit, imageDurationSec: Number(e.target.value) })}
                  />
                </Field>
              )}
              {soundTooLong && (
                <p className="text-xs text-warn">
                  O trecho tem {duration.toFixed(1)} s, mas figurinhas com som tocam até {SOUND_STICKER.maxSec} s. O
                  vídeo será gerado só com os primeiros {SOUND_STICKER.maxSec} s; ajuste o início e o fim para escolher a
                  melhor parte.
                </p>
              )}
            </fieldset>
            <button
              type="button"
              onClick={generateSound}
              disabled={disabled || (audio.mode === "file" && !audio.file)}
              className="btn btn-primary mt-4 w-full"
            >
              Gerar vídeo para figurinha com som
            </button>
            {video && (
              <div className="mt-5 space-y-3">
                <video src={video.url} controls playsInline className="mx-auto aspect-square w-full max-w-[280px] rounded-xl bg-black" />
                <div className="flex flex-wrap gap-2">
                  <a href={video.url} download={video.name} className="btn btn-primary flex-1">
                    Baixar MP4 ({formatBytes(video.size)})
                  </a>
                  {audioOut && (
                    <a href={audioOut.url} download={audioOut.name} className="btn flex-1">
                      Baixar só o áudio ({formatBytes(audioOut.size)})
                    </a>
                  )}
                </div>
                <div className="rounded-xl border border-line p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">Receber no WhatsApp</span>
                    <BotBadge bot={bot} />
                  </div>
                  {bot?.configured ? (
                    <form
                      className="flex flex-wrap gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void sendViaBot();
                      }}
                    >
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="55 11 99999-8888"
                        aria-label="Número de WhatsApp com DDI e DDD"
                        className="field min-w-0 flex-1"
                      />
                      <button type="submit" disabled={!!busy || !bot.connected} className="btn btn-primary">
                        Enviar figurinha com som
                      </button>
                    </form>
                  ) : (
                    <p className="text-xs text-muted">
                      O robô não está configurado neste servidor (veja <code>bot/README.md</code>). Use o passo a passo
                      abaixo.
                    </p>
                  )}
                  {botResult && (
                    <p className={`mt-2 text-sm ${botResult.ok ? "text-ok" : "text-danger"}`}>{botResult.text}</p>
                  )}
                </div>
                <details className="text-sm text-muted">
                  <summary className="cursor-pointer font-medium text-foreground">
                    Ou crie no próprio WhatsApp (precisa do botão Adicionar som)
                  </summary>
                  <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
                  <li>Envie o MP4 para o celular e salve na galeria.</li>
                  <li>
                    No WhatsApp, abra uma conversa → figurinhas → <b>Criar figurinha</b> → escolha o vídeo.
                  </li>
                  <li>
                    Toque no ícone de som (<b>Adicionar som</b>) e escolha o áudio original do vídeo, ou o arquivo de
                    áudio baixado aqui.
                  </li>
                  <li>Envie. A figurinha fica salva com o som.</li>
                </ol>
                <p className="text-xs text-muted">
                  Sem o botão <b>Adicionar som</b> no passo 3, o recurso ainda não chegou à sua conta. Atualize o
                  WhatsApp e tente de novo em alguns dias.
                </p>
                </details>
              </div>
            )}
          </Card>

          {gallery.length > 1 && (
            <Card title="Criadas nesta sessão">
              <div className="grid grid-cols-4 gap-3 sm:grid-cols-6">
                {gallery.map((g) => (
                  <a
                    key={g.url}
                    href={g.url}
                    download={g.name}
                    title={`Baixar ${g.name}`}
                    className="checker block aspect-square overflow-hidden rounded-lg"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={g.url} alt={g.name} className="h-full w-full object-contain" />
                  </a>
                ))}
              </div>
            </Card>
          )}
        </section>
      </div>

      {busy && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center gap-4">
            <span className="text-sm font-medium">{busy}…</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-line">
              <div
                className="h-full bg-accent transition-[width]"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StickerResultView({ out }: { out: StickerOutput }) {
  const r = out.result;
  return (
    <div className="mt-5 grid gap-4 sm:grid-cols-[160px_1fr]">
      <div className="checker aspect-square overflow-hidden rounded-xl">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={out.url} alt="Figurinha gerada" className="h-full w-full" />
      </div>
      <div className="space-y-3">
        <p className="text-sm">
          <b>{formatBytes(out.size)}</b> · {r.animated ? `animada · ${r.info?.frameCount ?? "?"} quadros · ${r.fps} fps` : "estática"} ·
          qualidade {r.quality}
        </p>
        {r.trimmedToSec !== null && (
          <p className="text-xs text-warn">
            Muito pesada para o limite: a animação foi encurtada para {r.trimmedToSec.toFixed(1)} s. Para manter mais
            tempo, use um trecho mais curto, menos fps ou &quot;Inteiro&quot; com fundo transparente.
          </p>
        )}
        {!r.checks.every((c) => c.ok) && (
          <p className="text-xs text-danger">
            A figurinha não cumpre todos os requisitos do WhatsApp e pode ser recusada. Tente um trecho mais curto.
          </p>
        )}
        <ul className="space-y-1 text-sm">
          {r.checks.map((c) => (
            <li key={c.label} className={c.ok ? "text-ok" : "text-danger"}>
              {c.ok ? "✓" : "✗"} {c.label}
            </li>
          ))}
        </ul>
        <a href={out.url} download={out.name} className="btn btn-primary inline-flex">
          Baixar figurinha (.webp)
        </a>
        <p className="text-xs text-muted">
          No WhatsApp Web/Desktop, arraste o .webp para a conversa (costuma chegar como figurinha). No celular, use um app importador de figurinhas
          (ex.: &quot;Sticker Maker&quot;) para adicionar ao seu pacote.
        </p>
      </div>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
      <h2 className="mb-4 text-lg font-bold">{title}</h2>
      {children}
    </div>
  );
}

function Field({ label, group, children }: { label: string; group?: boolean; children: React.ReactNode }) {
  // Grupos de botões não podem ficar dentro de <label>: o clique no rótulo acionaria o primeiro botão.
  if (group) {
    return (
      <div role="group" aria-label={label} className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium">{label}</span>
        {children}
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}

function BotBadge({ bot }: { bot: { configured: boolean; connected: boolean } | null }) {
  if (!bot) return null;
  const [text, cls] = !bot.configured
    ? ["Robô não configurado", "bg-line text-muted"]
    : bot.connected
      ? ["Robô online", "bg-ok/15 text-ok"]
      : ["Robô offline", "bg-danger/15 text-danger"];
  return <span className={`rounded-full px-3 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}

function EngineBadge({ state }: { state: "loading" | "ready" | "error" }) {
  const map = {
    loading: ["Carregando conversor…", "bg-warn/15 text-warn"],
    ready: ["Conversor pronto", "bg-ok/15 text-ok"],
    error: ["Falha ao carregar o conversor", "bg-danger/15 text-danger"],
  } as const;
  const [text, cls] = map[state];
  return <span className={`rounded-full px-3 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}
