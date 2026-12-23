# Third-party work

What Breader ships or runs that others made, and the licence each one states for itself. A list only. Breader's own code is under the
[MIT License](LICENSE).

"Not stated here" means the licence isn't in anything this repository, its installed packages or its images carry. Written 2026-12-22.

## Code copied into the repository

| What | Where | Licence |
| --- | --- | --- |
| pi-agent-core and pi-ai, Breader's fork (github.com/earendil-works/pi) | `ai/pi/` | MIT (`ai/pi/*/LICENSE`) |

## Models

| What | Used for | Licence |
| --- | --- | --- |
| Phonon 31M English, Gradium (huggingface.co/gradium/phonon-31m-en) | reading aloud | Apache-2.0 |
| Phonon 40m French, German, Spanish, Portuguese, Arabic, Dutch, Finnish, Hindi, Italian, Japanese, Korean, Norwegian, Polish, Swedish, Gradium (huggingface.co/gradium/phonon-40m-fr, `-de`, `-es`, `-pt`, `-ar`, `-nl`, `-fi`, `-hi`, `-it`, `-ja`, `-ko`, `-no`, `-pl`, `-sv`) | reading aloud | CC BY-NC 4.0 |
| Phonon Voices, Gradium (huggingface.co/gradium/phonon-voices) | the voices of both | Apache-2.0 |
| Breader's panel model (`ai/panels/`), trained with Ultralytics 8.4.166 from its `yolo11s-pose.pt` | finding manga panels | Ultralytics and its weights: not stated here |
| CLAP, `larger_clap_music_and_speech`, LAION (huggingface.co/Xenova/larger_clap_music_and_speech) | the marker, hearing what a track is like | CLAP: Apache-2.0 (`ai/tools/clap.ts`). These ONNX files: not stated here |

Phonon's licences are as `shared/src/voice-files.json` and `README.md` give them. The files come from `models.breader.site`, unchanged.
The pages the panel model learned from are fetched from MangaDex and aren't in the repository (`ai/panels/README.md`).

## Fonts

| What | From | Licence |
| --- | --- | --- |
| Dongle | shipped with the app | OFL 1.1 (`frontend/src/styles/fonts/Dongle-OFL.txt`) |
| Doto | shipped with the app | OFL 1.1 (`frontend/src/styles/fonts/Doto-OFL.txt`) |
| Libron, made from Newsreader and Readerly | shipped with the app | OFL 1.1, Libron a reserved name (`frontend/src/styles/fonts/Libron-OFL.txt`) |
| Oxanium, Literata, EB Garamond, Atkinson Hyperlegible Next | Google Fonts, fetched by the browser | not stated here |

## Manga

Whose work the app shows. It credits them here.

| What | From |
| --- | --- |
| Series, chapters and pages | [MangaDex](https://mangadex.org) and the scanlation groups that made each chapter, and the other sites a reader picks, read through [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server) |
| Browse's lists, related and similar series | [AniList](https://anilist.co) |
| Readers' own lists, when they connect one | AniList, [MyAnimeList](https://myanimelist.net) and [MangaBaka](https://mangabaka.org) |

## Books and sounds

| What | Where | Licence |
| --- | --- | --- |
| Alice's Adventures in Wonderland | `frontend/public/samples/` | "Public domain in the USA." (the file's own words), from Project Gutenberg |
| Flatland, Pride and Prejudice, The Gift of the Magi, The Time Machine, The Yellow Wallpaper | `frontend/public/samples/` | Project Gutenberg License, in each file |
| The voices' samples | `frontend/public/voices/` | said by Phonon, above |

## Programs

In the server image (`server/Dockerfile`):

| What | Licence |
| --- | --- |
| Node.js 24 | MIT, and others for the parts in it (its `LICENSE`) |
| Debian 13 (trixie), 315 packages, each with its own | in the image, `/usr/share/doc/<package>/copyright` |
| ffmpeg 7.1, Debian's build | GPL, version 2 or later, as this build says (`ffmpeg -L`) |
| PostgreSQL 17's client | PostgreSQL |
| tini | MIT (Expat) |
| yt-dlp | Unlicense |
| yt-dlp-ejs, which comes with it | Unlicense AND MIT AND ISC |
| mutagen, which comes with it | GPL-2.0-or-later |
| certifi, which comes with it | MPL-2.0 |
| pycryptodomex, which comes with it | BSD, Public Domain |
| requests, which comes with it | Apache-2.0 |
| brotli, charset-normalizer, urllib3, which come with it, and pip | MIT |
| idna, websockets, which come with it | BSD-3-Clause |
| CLIProxyAPI 8.0.42 (github.com/router-for-me/CLIProxyAPI) | not stated here |

Run beside it, each from its own image or package:

| What | Where | Licence |
| --- | --- | --- |
| Suwayomi v2.4.2366 | home, Azure, AWS | MPL-2.0 (its image's label) |
| Extensions from Keiyoushi's store, fetched by Suwayomi | home, Azure, AWS | not stated here |
| PostgreSQL 17 | home, GCP | PostgreSQL |
| pgvector | home, GCP | PostgreSQL's words (`/usr/share/doc/pgvector/LICENSE` in its image) |
| Redis 8 | home | not stated here |
| cloudflared | home, GCP, AWS | not stated here |
| Cloudflare WARP | GCP | not stated here |
| SearXNG, wherever `SEARXNG_URL` points | the marker's web search | AGPL-3.0-or-later (its image's label) |
| RustFS | the development stack only | Apache-2.0 (its image's label) |

## npm packages

What the app, the server and the marker depend on, and what those bring, by the licence each `package.json` states. Versions are in
`package-lock.json` and `ai/package-lock.json`. It's a little more than what ships: a bundle leaves out what it never calls. The app fetches
the WebAssembly of `onnxruntime-web` and `phonon-tts` from jsDelivr as it runs; what's inside phonon-tts's is in its own
`THIRD_PARTY_LICENSES.md`. The marker also holds the app's book parsers and a few of the server's packages.

This part is written by a script. After changing a dependency, run `npm ci` here and in `ai/`, then:

```sh
node frontend/scripts/thirdParty.mjs
```

<!-- npm: start -->

### The app

- **MIT** (28): @napi-rs/canvas, @napi-rs/canvas-linux-arm64-gnu, @napi-rs/canvas-linux-x64-gnu, @types/node, @types/trusted-types, core-util-is, framer-motion, immediate, isarray, lie, marked, motion, motion-dom, motion-utils, onnxruntime-common, onnxruntime-web, platform, process-nextick-args, react, react-dom, readable-stream, safe-buffer, scheduler, setimmediate, string_decoder, undici-types, util-deprecate, zod
- **BSD-3-Clause** (10): @protobufjs/aspromise, @protobufjs/base64, @protobufjs/codegen, @protobufjs/eventemitter, @protobufjs/fetch, @protobufjs/float, @protobufjs/path, @protobufjs/pool, @protobufjs/utf8, protobufjs
- **Apache-2.0** (4): flatbuffers, idb-keyval, long, pdfjs-dist
- **ISC** (2): guid-typescript, inherits
- **(MIT AND Zlib)** (1): pako
- **(MIT OR GPL-3.0-or-later)** (1): jszip
- **(MPL-2.0 OR Apache-2.0)** (1): dompurify
- **0BSD** (1): tslib
- **LGPL-3.0** (1): @breezystack/lamejs
- **MIT OR Apache-2.0** (1): phonon-tts

### The server

- **MIT** (67): @better-auth/core, @better-auth/drizzle-adapter, @better-auth/kysely-adapter, @better-auth/memory-adapter, @better-auth/mongo-adapter, @better-auth/prisma-adapter, @better-auth/telemetry, @better-auth/utils, @better-fetch/fetch, @hono/node-server, @img/colour, @noble/ciphers, @noble/curves, @noble/hashes, @noble/post-quantum, @pinojs/redact, @redis/client, @scure/base, @standard-schema/spec, adm-zip, atomic-sleep, better-auth, better-call, bowser, define-data-property, define-properties, defu, es-define-property, es-errors, escape-string-regexp, globalthis, gopd, has-property-descriptors, hono, jose, kysely, matcher, nanostores, object-keys, on-exit-leak-free, onnxruntime-common, onnxruntime-node, pg, pg-cloudflare, pg-connection-string, pg-pool, pg-protocol, pg-types, pgpass, pino, pino-abstract-transport, pino-std-serializers, postgres-array, postgres-bytea, postgres-date, postgres-interval, process-warning, quick-format-unescaped, real-require, rou3, safe-stable-stringify, serialize-error, set-cookie-parser, sonic-boom, thread-stream, xtend, zod
- **Apache-2.0** (30): @aws-sdk/checksums, @aws-sdk/client-s3, @aws-sdk/core, @aws-sdk/credential-provider-env, @aws-sdk/credential-provider-http, @aws-sdk/credential-provider-ini, @aws-sdk/credential-provider-login, @aws-sdk/credential-provider-node, @aws-sdk/credential-provider-process, @aws-sdk/credential-provider-sso, @aws-sdk/credential-provider-web-identity, @aws-sdk/middleware-sdk-s3, @aws-sdk/nested-clients, @aws-sdk/s3-request-presigner, @aws-sdk/signature-v4-multi-region, @aws-sdk/token-providers, @aws-sdk/types, @aws-sdk/xml-builder, @aws/lambda-invoke-store, @img/sharp-linux-arm64, @img/sharp-linux-x64, @smithy/core, @smithy/credential-provider-imds, @smithy/fetch-http-handler, @smithy/node-http-handler, @smithy/signature-v4, @smithy/types, detect-libc, drizzle-orm, sharp
- **ISC** (3): pg-int8, semver, split2
- **BSD-3-Clause** (2): age-encryption, global-agent
- **LGPL-3.0-or-later** (2): @img/sharp-libvips-linux-arm64, @img/sharp-libvips-linux-x64
- **(MIT OR CC0-1.0)** (1): type-fest
- **0BSD** (1): tslib
- **LGPL-3.0** (1): @breezystack/lamejs
- **MIT OR Apache-2.0** (1): phonon-tts

### The marker

- **MIT** (51): @asamuzakjp/css-color, @asamuzakjp/dom-selector, @bramus/specificity, @csstools/css-calc, @csstools/css-color-parser, @csstools/css-parser-algorithms, @csstools/css-tokenizer, @exodus/bytes, @types/node, @types/retry, agent-base, base64-js, bidi-js, bignumber.js, css-tree, data-uri-to-buffer, data-urls, debug, decimal.js, extend, fetch-blob, formdata-polyfill, html-encoding-sniffer, https-proxy-agent, is-potential-custom-element-name, jsdom, json-bigint, jwa, jws, ms, node-domexception, node-fetch, p-retry, parse5, partial-json, punycode, require-from-string, retry, safe-buffer, tldts, tldts-core, tr46, typebox, undici, undici-types, w3c-xmlserializer, web-streams-polyfill, whatwg-mimetype, whatwg-url, ws, xmlchars
- **BSD-3-Clause** (13): @protobufjs/aspromise, @protobufjs/base64, @protobufjs/codegen, @protobufjs/eventemitter, @protobufjs/fetch, @protobufjs/float, @protobufjs/path, @protobufjs/pool, @protobufjs/utf8, buffer-equal-constant-time, protobufjs, source-map-js, tough-cookie
- **Apache-2.0** (9): @google/genai, @mozilla/readability, ecdsa-sig-formatter, gaxios, gcp-metadata, google-auth-library, google-logging-utils, long, xml-name-validator
- **BSD-2-Clause** (2): entities, webidl-conversions
- **MIT-0** (2): @csstools/color-helpers, @csstools/css-syntax-patches-for-csstree
- **BlueOak-1.0.0** (1): lru-cache
- **CC0-1.0** (1): mdn-data
- **ISC** (1): saxes

<!-- npm: end -->
