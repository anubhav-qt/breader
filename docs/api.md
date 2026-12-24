# The API's addresses

Every address the API answers, by the file that answers it. What each takes and gives is in that file, and in `shared/src/`.
Made by a script, never by hand: `node frontend/scripts/apiList.mjs`.

## server/src/app.ts

- GET, POST `/v1/auth/*`

## server/src/routes/health.ts

- GET `/health`
- GET `/ready`

## server/src/routes/admin.ts

- GET `/admin`
- GET `/admin/engine`
- GET `/admin/status`
- GET `/admin/stream`
- POST `/admin/settings`
- POST `/admin/stages`
- POST `/admin/models/check`
- POST `/admin/calls/stop`
- POST `/admin/queue`
- POST `/admin/first`
- POST `/admin/jobs/:name/run`
- POST `/admin/jobs/:name/on`
- GET `/admin/feedback`
- GET `/admin/feedback/:id/pictures/:n`
- GET `/admin/extensions`
- POST `/admin/extensions`
- GET `/admin/trackers/asks`
- POST `/admin/trackers/asks/done`
- GET `/admin/languages/asks`
- POST `/admin/languages/asks/done`
- POST `/admin/feedback/:id/working`
- POST `/admin/feedback/:id/done`
- POST `/admin/music`
- GET `/admin/accounts`
- POST `/admin/accounts/connect`
- POST `/admin/accounts/finish`
- POST `/admin/accounts/:id/first`
- GET `/admin/accounts/status`
- POST `/admin/accounts/cancel`
- DELETE `/admin/accounts/:id`

## server/src/routes/account.ts

- GET `/v1/login-options`
- POST `/v1/session/account`

## server/src/routes/keys.ts

- GET `/v1/account/keys`
- POST `/v1/account/keys`

## server/src/routes/libraries.ts

- POST `/v1/libraries`
- POST `/v1/session/key`
- DELETE `/v1/session`
- GET `/v1/me`

## server/src/routes/sync.ts

- POST `/v1/sync/push`
- GET `/v1/sync/pull`

## server/src/routes/files.ts

- POST `/v1/uploads`
- POST `/v1/uploads/:id/complete`
- GET `/v1/files/:id/link`
- GET `/v1/files/:id`

## server/src/routes/shelf.ts

- POST `/v1/shared/create`
- POST `/v1/shared/key`
- POST `/v1/shared/open`
- POST `/v1/shared/books`
- POST `/v1/shared/copy`
- POST `/v1/shared/remove`
- POST `/v1/shared/ask`
- POST `/v1/shared/asks`
- POST `/v1/shared/answer`
- POST `/v1/shared/add`
- POST `/v1/shared/link`
- GET `/v1/shared/cover/:file`
- GET `/v1/shared/public`
- POST `/v1/shared/public`
- POST `/v1/shared/name`
- GET `/v1/shared/feed`

## server/src/routes/voices.ts

- GET `/v1/voices`
- GET `/v1/voices/files/:id/link`

## server/src/routes/ai.ts

- GET `/v1/books/:bookId/ai`
- GET `/v1/books/:bookId/revisit`
- GET `/v1/books/:bookId/voices`
- GET `/v1/books/:bookId/cast`
- GET `/v1/books/:bookId/music`
- GET `/v1/books/:bookId/music/:n`
- GET `/v1/ai/first`
- POST `/v1/ai/first`

## server/src/routes/feedback.ts

- POST `/v1/feedback`
- POST `/v1/feedback/replies`

## server/src/routes/news.ts

- POST `/v1/news/seen`

## server/src/routes/speech.ts

- GET `/v1/speech`
- POST `/v1/speech/ready`
- POST `/v1/speech/say`

## server/src/routes/audiobooks.ts

- GET `/v1/audiobooks/info`
- any `/v1/audiobooks/*`

## server/src/routes/panels.ts

- GET `/v1/panels`
- POST `/v1/panels/seat`
- POST `/v1/panels/seat/leave`
- GET `/v1/panels/seats`
- GET `/v1/panels/:id/kept`
- GET `/v1/panels/:id/:n`
- POST `/v1/panels/:id/:n`
- GET `/v1/panels/rater`
- GET `/v1/panels/:id/:n/votes`
- POST `/v1/panels/:id/:n/votes/page`
- POST `/v1/panels/:id/:n/votes`

## server/src/routes/manga.ts

- GET `/v1/manga`
- GET `/v1/manga/search`
- GET `/v1/manga/series/:id`
- GET `/v1/manga/series/:id/chapters`
- GET `/v1/manga/series/:id/copies`
- GET `/v1/manga/series/:id/places`
- GET `/v1/manga/chapter/:id/:n`
- GET `/v1/manga/cover/:id/:file`
- GET `/v1/manga/anilist`
- GET `/v1/manga/anilist/find`
- GET `/v1/manga/anilist/search`
- GET `/v1/manga/anilist/names`
- GET `/v1/manga/saved`
- GET `/v1/manga/saved/names`
- GET `/v1/manga/anilist/found`
- GET `/v1/manga/anilist/mal`
- GET `/v1/manga/anilist/cover/:id`
- GET `/v1/manga/anilist/:id/found`
- GET `/v1/manga/anilist/:id`
- GET `/v1/manga/lists/:tracker/:user`
- GET `/v1/manga/down`
- GET `/v1/manga/source/chapter/:id`
- GET `/v1/manga/source/chapter/:id/:n`
- GET `/v1/manga/source/:id`
- GET `/v1/manga/source/:id/chapters`
- GET `/v1/manga/source/:id/copies`
- GET `/v1/manga/source/:id/places`
- GET `/v1/manga/source/:id/cover`

## server/src/routes/trackers.ts

- GET `/v1/trackers`
- POST `/v1/trackers/:tracker/connect`
- DELETE `/v1/trackers/:tracker`
- GET `/v1/trackers/mangabaka/list`
- POST `/v1/trackers/ask`
- POST `/v1/trackers/sync-now`
- POST `/v1/trackers/series`
- GET `/v1/trackers/unsure`
- POST `/v1/trackers/checked`

## server/src/routes/extensions.ts

- GET `/v1/extensions`
- GET `/v1/extensions/store`
- POST `/v1/extensions/add`
- POST `/v1/extensions/remove`
- POST `/v1/extensions/ask`
- POST `/v1/extensions/ask-language`
