# One image, seven commands (build context: the repository root):
#   node dist/cluster.js      the API launcher (default): 1 copy in-process, or API_COPIES workers
#   node dist/api.js          a single API process directly, as ROLE=laptop or ROLE=fallback
#   node dist/worker.js       the laptop's feed, file copy and backups
#   node dist/standby.js      a standby that feeds every read copy while the laptop is quiet (GCP, ADR 0004)
#   node dist/migrate.js      schema migrations for Supabase and the copy
#   node dist/engine/main.js  an engine: the voices and the panel model (src/engine/, ADR 0002)
#   node ai/dist/marker.js    voice marks, music and Revisit notes for books with AI on (ai/tools/marker.ts)
#   node ai/dist/sample.js    a few passages from a book, for the model to tell its language by (server/src/jobs/langs.ts)
# The bundles are plain JavaScript, so they are built once on the building machine's own platform.
# The image is Debian, not Alpine: the engine's ONNX Runtime is built for glibc.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
COPY shared/package.json shared/
COPY server/package.json server/
# The frontend's packages too: the marker reads books with the app's own parsers.
RUN npm ci --workspace server --workspace shared --workspace frontend --ignore-scripts --no-audit --no-fund
COPY ai/package.json ai/package-lock.json ai/
RUN npm ci --prefix ai --omit=dev --ignore-scripts --no-audit --no-fund
COPY shared shared
COPY server server
# The panel model's round, built into the API (src/panels/round.ts).
COPY ai/panels/model/live.json ai/panels/model/
RUN npm run build -w server
COPY frontend/src/books frontend/src/books
COPY frontend/src/lib/format.ts frontend/src/lib/cutText.ts frontend/src/lib/words.ts frontend/src/lib/
COPY frontend/src/features/reader/dom.ts frontend/src/features/reader/search.ts frontend/src/features/reader/
COPY ai/build.mjs ai/
COPY ai/pi ai/pi
COPY ai/tools ai/tools
RUN node ai/build.mjs

# The cover encoder (manga/covers.ts) and ONNX Runtime (engine/worker.ts) are native code: the
# builds for the image's own platform, fetched on the building machine's, at the versions the
# lockfile has. Only that platform's ONNX Runtime files are kept (about 25 MB of the package's 300).
FROM --platform=$BUILDPLATFORM node:24-alpine AS native
ARG TARGETARCH
WORKDIR /native
COPY package-lock.json /tmp/
RUN cpu=$TARGETARCH && if [ "$cpu" = amd64 ]; then cpu=x64; fi \
  && v() { node -p "require('/tmp/package-lock.json').packages['node_modules/$1'].version"; } \
  && npm install --no-package-lock --no-audit --no-fund --ignore-scripts --os=linux --libc=glibc --cpu=$cpu "sharp@$(v sharp)" "onnxruntime-node@$(v onnxruntime-node)" \
  && bin=node_modules/onnxruntime-node/bin/napi-v6 \
  && find "$bin" -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} + \
  && find "$bin/linux" -mindepth 1 -maxdepth 1 ! -name "$cpu" -exec rm -rf {} + \
  && rm -rf node_modules/onnxruntime-node/script

# The AI accounts' proxy, CLIProxyAPI (server/src/jobs/cliproxy.ts): its static build, for the
# image's platform, checked against the checksums its release lists. curl, not busybox wget:
# wget tries only GitHub's first address, and a refused one failed the ship (2026-12-11).
FROM --platform=$BUILDPLATFORM node:24-alpine AS cliproxy
ARG TARGETARCH
ARG CLIPROXY=8.0.42
WORKDIR /cliproxy
RUN apk add --no-cache curl
RUN arch=amd64 && sum=fb058791b2957a09542782213fda57eab97b12c5d21560e0a64b8741a0ade4a7 \
  && if [ "$TARGETARCH" = arm64 ]; then arch=aarch64 && sum=f55b785b4f8730b176b09864fc6fcf1411ba32cd5e7b5b338952081bcaa54e87; fi \
  && file="CLIProxyAPI_${CLIPROXY}_linux_${arch}_no-plugin.tar.gz" \
  && curl -fsSL --connect-timeout 10 -o "$file" "https://github.com/router-for-me/CLIProxyAPI/releases/download/v${CLIPROXY}/$file" \
  && echo "$sum  $file" | sha256sum -c - \
  && tar -xzf "$file" cli-proxy-api

FROM node:24-trixie-slim
# pg_dump for backups (must be at least the copy's major version), tini to forward signals, wget
# for the health checks. ffmpeg and yt-dlp for the marker's music (ai/tools/youtube.ts, sound.ts):
# yt-dlp in a Python venv the worker can write to, since it keeps it current every day (jobs/ytdlp.ts),
# with the newest that has been out for 3 days. Debian's own pip is too old to be told that.
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-17 tini tzdata ffmpeg python3 python3-venv wget ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/yt-dlp \
  && /opt/yt-dlp/bin/pip install --no-cache-dir "pip==26.2.2" \
  && /opt/yt-dlp/bin/pip install --no-cache-dir --uploaded-prior-to=P3D "yt-dlp[default]" \
  && mkdir -p /data/files /data/backups /data/voices /data/manga /data/egress && chown -R node:node /data /opt/yt-dlp
ENV YT_DLP=/opt/yt-dlp/bin/yt-dlp
# Native ONNX Runtime would send telemetry over HTTPS.
ENV ORT_DISABLE_TELEMETRY=1
COPY --from=cliproxy /cliproxy/cli-proxy-api /usr/local/bin/cli-proxy-api
WORKDIR /app
ENV NODE_ENV=production
# The commit, shown by /health, so you can see which version each server runs.
ARG RELEASE=dev
ENV RELEASE=$RELEASE
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/server/drizzle ./drizzle
# The panel model the engine finds manga panels with (src/engine/), one round of ai/panels.
COPY ai/panels/model/live.onnx ai/panels/model/live.json ./panels/
# The engine's MP3 encoder sits beside the bundle rather than in it (build.mjs), and the cover
# encoder and ONNX Runtime too, built for this platform.
COPY --from=build /app/node_modules/@breezystack/lamejs ./node_modules/@breezystack/lamejs
COPY --from=native /native/node_modules ./node_modules
# The marker, which the worker runs: its bundle, the procedure its prompts quote, the sealed NVIDIA
# key (ai/tools/seal.ts), and the two packages that load files of their own (ai/build.mjs): jsdom
# whole, and only the build of pdf.js it uses, with its letter tables (ai/tools/openPdf.ts).
COPY --from=build /app/ai/dist ./ai/dist
COPY ai/procedure.md ai/nvidia-key.enc ./ai/
# Breader's AniList and MyAnimeList app keys, sealed the same way (src/trackers/sealedKeys.ts).
COPY server/trackers-keys.enc ./
# What says a database is really Supabase's (src/db/tls.ts), once its certificate is there.
COPY server/certs ./certs
COPY --from=build /app/ai/node_modules ./ai/node_modules
COPY --from=build /app/node_modules/pdfjs-dist/package.json ./node_modules/pdfjs-dist/
COPY --from=build /app/node_modules/pdfjs-dist/legacy/build/pdf.mjs /app/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs ./node_modules/pdfjs-dist/legacy/build/
COPY --from=build /app/node_modules/pdfjs-dist/cmaps ./node_modules/pdfjs-dist/cmaps
USER node
EXPOSE 8787 8790
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/cluster.js"]
