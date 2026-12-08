# Figurinhas Fácil

App web (Next.js + TypeScript) para **baixar, editar e criar figurinhas do WhatsApp**: estáticas, animadas e com som.
A edição roda **no navegador** com [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). Os arquivos só saem do
navegador no download por link (`/api/fetch-media`) e quando você pede para o robô enviar a figurinha com som.

## O que faz

| Entrada | Saída |
| --- | --- |
| Vídeo (MP4, WebM, MOV), GIF, imagem (PNG/JPG/WebP), figurinha `.webp` animada, ou um link | Figurinha `.webp` 512×512 (estática ou animada) |
| O mesmo + áudio (do vídeo ou de outro arquivo) | **Figurinha com som** enviada pelo robô no WhatsApp, ou MP4 + `.m4a` para criar no app |

Edição: corte (início/fim), velocidade, fps, enquadramento (inteiro/preencher), fundo transparente ou colorido,
texto em cima/embaixo (com emoji), volume do áudio.

A figurinha é validada contra os limites oficiais ([README Android do WhatsApp/stickers](https://github.com/WhatsApp/stickers/blob/main/Android/README.md)):
512×512 px, estática ≤ 100 KB, animada ≤ 500 KB, ≤ 10 s e quadros ≥ 8 ms. Se ficar grande, o app reduz
qualidade e fps sozinho e, em último caso, encurta a animação.

## Figurinhas com som

O WhatsApp (nov/2026) tem figurinhas com som, mas só deixa *criar* no editor do app do celular, e o botão
**Adicionar som** ainda não chegou a todas as contas. Muitas contas já conseguem **receber e tocar**. Por isso há dois
caminhos:

**1. Pelo robô (recomendado).** O app gera o MP4 (até 5 s), e o robô (`bot/`) converte para o formato de uma figurinha
com som real e a **envia pelo WhatsApp**. Você toca para ouvir e favorita ⭐ para salvar. Funciona para quem só
consegue *receber*. Formato descoberto capturando uma figurinha com som real:

```
audioStickerMessage { message { stickerMessage {
  WebP animado 512×512 (isAnimated, EXIF do pacote), ≤ 500 KB
  audioMessage { OGG Opus mono 48 kHz ~64 kbps, seconds: 5 }
} } }
```

> ⚠️ O robô usa o Baileys, cliente **não oficial** do WhatsApp. Isso viola os termos do WhatsApp e o número do robô
> pode ser banido. Use um número dedicado e envie só para quem pediu (`ALLOWED_NUMBERS`).

**2. Manual.** Baixe o MP4, salve na galeria e, no WhatsApp: figurinhas → **Criar figurinha** → escolha o vídeo →
**Adicionar som**. O editor corta vídeos para ~6 s. Sem o botão de som, sai uma figurinha muda. Não existe no
WhatsApp Web/Desktop.

## Como rodar

### Pré-requisitos

- **Node.js 20 ou mais novo** ([nodejs.org](https://nodejs.org)). Confira com `node -v`.
- Git, para clonar o projeto.
- Chrome ou Edge atualizados (o editor roda no navegador).
- Só para figurinhas com som pelo robô: um WhatsApp no celular para conectar como "aparelho conectado" (de
  preferência um número dedicado, veja o aviso acima).

### 1. Só o editor (figurinhas sem som e MP4 para criar no WhatsApp)

```bash
git clone https://github.com/isacna/whatsapp-tickets-easy.git
cd whatsapp-tickets-easy
npm install        # instala tudo e copia o ffmpeg.wasm para public/ffmpeg
npm run dev        # abre em http://localhost:3000
```

Pronto: escolha um vídeo, GIF, imagem ou link, edite e baixe a figurinha. Sem o robô configurado, a seção
"Figurinha com som" mostra *Robô não configurado* e oferece o passo a passo manual.

### 2. Com o robô (receber a figurinha com som no WhatsApp)

São dois processos: o **robô** (pasta `bot/`) e o **app**. Use dois terminais.

**a) Gere um token secreto** (qualquer texto aleatório longo, o mesmo nos dois lados):

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

**b) Configure e ligue o robô** (terminal 1):

```bash
cd bot
npm install
cp .env.example .env          # no Windows (cmd): copy .env.example .env
```

Edite `bot/.env`:

```ini
BOT_TOKEN=cole-o-token-aqui
PORT=3333
# números que podem receber (DDI+DDD+número), separados por vírgula; vazio = só a própria conta do robô
ALLOWED_NUMBERS=5511999998888
```

```bash
npm run server
```

Na primeira vez aparece um **QR code** no terminal. No celular: WhatsApp → **Aparelhos conectados** →
**Conectar um aparelho** → escaneie. A sessão fica salva em `bot/data/auth` (não vai para o git); nas próximas vezes
o robô conecta sozinho. Quando aparecer `✅ WhatsApp conectado`, deixe esse terminal aberto.

**c) Configure e ligue o app** (terminal 2, na raiz do projeto):

```bash
cp .env.example .env.local    # no Windows (cmd): copy .env.example .env.local
```

Edite `.env.local` com o **mesmo** token:

```ini
BOT_URL=http://127.0.0.1:3333
BOT_TOKEN=cole-o-mesmo-token-aqui
```

```bash
npm run dev
```

**d) Use:** em http://localhost:3000, escolha um vídeo, vá em **4. Figurinha com som** → *Gerar vídeo para
figurinha com som* → digite seu número (ou deixe vazio para a conversa "Você" da conta do robô) → **Enviar figurinha
com som**. No WhatsApp, toque na figurinha para ouvir e favorite ⭐ para salvar.

### Produção

```bash
npm run build && npm start    # app (porta 3000)
```

- O **app** precisa de um servidor Node (Vercel, VPS etc.), não de export estático, por causa das rotas de API.
- O **robô** precisa ficar sempre ligado com a sessão do WhatsApp, então **não roda na Vercel**: use um PC, VPS,
  Railway, Fly etc. Para expor, use `HOST=0.0.0.0` com HTTPS na frente e aponte `BOT_URL` para ele.

### Problemas comuns

| Sintoma | Solução |
| --- | --- |
| "Robô offline" no app | O `npm run server` não está rodando, ou `BOT_URL`/`BOT_TOKEN` diferem entre `.env.local` e `bot/.env`. Reinicie o app após mudar o `.env.local`. |
| "Número não liberado no robô" | Adicione o número em `ALLOWED_NUMBERS` no `bot/.env` e reinicie o robô. |
| Robô cai com "Sessão aberta em outro processo" | Só um entre `server`, `send` e `capture` pode rodar por vez. |
| Robô pede QR de novo / "Sessão desconectada" | O aparelho foi removido no celular. Apague `bot/data/auth` e rode `npm run server` de novo. |
| "Conversor" não carrega | Rode `npm install` de novo (ele copia o ffmpeg.wasm para `public/ffmpeg`). |

## Estrutura

```
scripts/copy-ffmpeg.mjs        copia @ffmpeg/ffmpeg + @ffmpeg/core para public/ffmpeg (fora do bundler)
src/lib/ffmpeg.ts              carrega o ffmpeg.wasm (single-thread, sem COOP/COEP) e serializa execuções
src/lib/pipeline.ts            entrada → filtros → WebP (com redução automática) / MP4 / M4A
src/lib/decode-webp.ts         decodifica WebP animado via ImageDecoder (o ffmpeg.wasm não lê esse formato)
src/lib/webp-info.ts           lê o cabeçalho WebP para validar tamanho, animação e duração
src/lib/text-overlay.ts        renderiza o texto num canvas (suporta emoji, sem embutir fontes)
src/lib/limits.ts              limites do WhatsApp e de entrada
src/app/api/fetch-media        baixa mídia por link (bloqueia rede interna, limite de 60 MB, lê og:video/og:image)
src/app/api/sound-sticker      repassa o MP4 ao robô (token só no servidor) e informa se ele está online
bot/src/server.ts              serviço do robô: API HTTP + sessão do WhatsApp (Baileys)
bot/src/convert.ts             vídeo → WebP animado + Opus no formato da figurinha com som (ffmpeg-static)
bot/src/whatsapp.ts            conexão, resolução do número e envio do audioStickerMessage
bot/src/capture.ts             investigação: grava a estrutura de figurinhas recebidas
bot/src/favorites.ts           investigação: lê a sincronização de figurinhas favoritas
src/components/StickerStudio.tsx  interface
```

## Limitações conhecidas

- Decodificar WebP animado depende do `ImageDecoder` (testado no Chrome; Edge deve funcionar; Firefox/Safari não testados).
- Arquivos de entrada até 60 MB; vídeos longos consomem bastante memória no navegador.
- Enviar o `.webp` pelo WhatsApp Web costuma resultar em figurinha, mas isso depende do WhatsApp; no celular use um
  app importador de figurinhas.
