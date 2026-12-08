# bot/ — robô de figurinhas com som

Serviço que envia **figurinhas com som** pelo WhatsApp, para quem ainda não tem o botão "Adicionar som" (o mesmo
princípio do figurinhascomaudio.vercel.app). Testado em dez/2026: a figurinha chegou e tocou o som no iPhone.

## Uso com o app (servidor)

```bash
npm install
cp .env.example .env    # BOT_TOKEN, PORT, ALLOWED_NUMBERS
npm run server          # 1ª vez: escaneie o QR (WhatsApp > Aparelhos conectados)
```

- `GET /status` e `POST /sound-sticker?to=me|5511999998888` (corpo = vídeo), sempre com
  `Authorization: Bearer <BOT_TOKEN>`. O app chama isso pela rota `/api/sound-sticker`.
- Só envia para a própria conta ("me") e para números em `ALLOWED_NUMBERS`. Limite de 10 envios por minuto e um
  envio por vez.
- Escuta só em `127.0.0.1` por padrão (`HOST=0.0.0.0` para expor; nesse caso use HTTPS na frente).
- Só um processo pode usar a sessão: `server`, `send` e `capture` não rodam ao mesmo tempo.

O que já se sabe: o protocolo do WhatsApp (Baileys 7.1.1, `protococktail`) tem `Message.audioStickerMessage`
(`FutureProofMessage`, que embrulha outra mensagem) e `StickerAudio` (url, mimetype, seconds, waveform, chaves de
mídia). O conteúdo interno ainda precisa ser capturado.

> ⚠️ Usa uma biblioteca **não oficial** (Baileys). Viola os termos do WhatsApp e pode levar ao banimento do número
> conectado. A captura só **escuta** (não envia nada), mas o ideal é usar um número de teste.

## Fase 1: capturar uma figurinha com som

```bash
cd bot
npm install
npm run capture
```

1. Escaneie o QR em WhatsApp → **Aparelhos conectados** → **Conectar um aparelho**.
2. Mande (ou encaminhe) uma figurinha **com som** para esse número. Encaminhar para a conversa "Você" também funciona.
3. O script grava em `bot/data/captures/<id>/` o `message.json` (estrutura) e as mídias (`.webp`, áudio).

Por privacidade, o script só grava mensagens com figurinha; o resto é ignorado. `bot/data/` contém as credenciais da
sessão e está no `.gitignore`: **nunca commite essa pasta**. Para desconectar, remova o aparelho no celular e apague
`bot/data/auth`.

## Resultado da captura (dez/2026)

Uma figurinha com som real chega assim:

```
audioStickerMessage { message { stickerMessage {
  WebP animado 512×512 (isAnimated: true, EXIF com dados do pacote), ~8 fps, ≤ 500 KB
  audioMessage { "audio/ogg; codecs=opus", mono 48 kHz ~64 kbps, seconds: 5 }
} } }
```

## Fase 2: enviar uma figurinha com som

Feche o `npm run capture` antes (duas conexões com a mesma sessão se derrubam).

```bash
npm run send -- caminho/video.mp4            # envia para você mesmo (conversa "Você")
npm run send -- video.mp4 --start 2          # trecho a partir de 2 s (máx. 5 s)
npm run send -- video.mp4 --audio som.mp3    # usa outro áudio
npm run send -- video.mp4 --dry              # só converte, salva em data/dry, não envia
```

O vídeo pode ser o MP4 gerado pelo app ("Figurinha com som").
