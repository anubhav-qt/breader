# When something breaks

What broke, how it shows, what to do. How each part is set up: `infra/README.md`. Past outages: `docs/incidents/`.

Commands for home run on the ThinkPad, in the checkout its updater runs. `ship.sh`, `wrangler` and `az` run on the Mac.

| Part | Address | If it's gone |
| --- | --- | --- |
| ThinkPad, "home" | `api.breader.site`, a Cloudflare Tunnel | GCP answers API calls, Azure the rest. No backups, AI marker, manga walk or list sync meanwhile |
| GCP, Oregon | `gcp.breader.site`, API calls only | readers in the Americas use home |
| Azure, Southeast Asia | `az1.breader.site`, and its own Suwayomi | nothing, while home is up: it sleeps |
| AWS, Mumbai | `sw.breader.site`, the watcher | only readers' own asks wake Azure, so the first ones wait |
| Modal | the voices and panels for Azure | slow devices can't read aloud or get panels while home is away |
| Supabase, Mumbai | the only writer | reading goes on, nothing is saved on the server |
| Cloudflare | Pages (the app), R2 (files, pages, backups), DNS, tunnels | see below |

## Look first

1. `https://breader.site/admin`: Infra maps every server, Health lists what fails. It needs one API server up and the admin token.
2. ```sh
   curl -s https://api.breader.site/ready     # home, Supabase, the copy, Redis; 503 only when Supabase is away
   curl -s https://gcp.breader.site/health    # never /ready in a loop: every byte sent there counts
   curl -s https://az1.breader.site/health    # this wakes it; give it a minute
   ```
   `release` in each is the commit it runs.
3. At home: `docker compose -f infra/compose.yml ps`, `... logs --since 1h api worker tunnel`, `tail infra/update.log`.
4. Errors: Sentry. Who tells you: `infra/README.md`, Monitoring.

## Home is off or broken

**Shows as:** `api.` doesn't answer, the heartbeat stops, the admin page says "ThinkPad away".
**By itself:** the app moves to the next server in seconds, and wakes Azure when it needs manga. After 10 missed minutes the AWS
watcher keeps Azure awake until home answers. Its Suwayomi starts empty and puts its sources in, so manga is slow for the first minutes.
**Do:** someone has to be at the machine.

- Power, network, then `docker info`. After a reboot the containers start by themselves.
- Something in the stack stopped: `docker compose -f infra/compose.yml up -d`. The updater does the same every 5 minutes while the
  API is meant to run. A service you stop yourself is started again too, unless the API is stopped as well.
- An update failed half way: `tail infra/update.log`, then the logs of `migrate`. It's tried again every 5 minutes.
- The machine is lost: `infra/README.md`, Moving the laptop.

Azure's free hours last about 4 days of an outage in a month. What happens past them: not known.

## Home runs, but its tunnel is down

**Shows as:** the same from outside, but this answers on the ThinkPad:
`docker compose -f infra/compose.yml exec api wget -qO- http://127.0.0.1:8787/ready`.
**Do:** `docker compose -f infra/compose.yml logs --tail 50 tunnel`, then `docker compose -f infra/compose.yml restart tunnel`. From the Mac,
`npx wrangler@4 tunnel info breader-laptop` lists its connections; none means it isn't reaching Cloudflare. A refused token: a new one
from Cloudflare › Zero Trust › Networks › Tunnels goes in `TUNNEL_TOKEN` in `infra/.env`, then `up -d tunnel`.

## Supabase is away

**Shows as:** `/ready` is 503 with `"primary":"down"`, on every server.
**By itself:** home and GCP read from their copies. Readers' changes wait in their browsers and go up later.
**Do:** look at status.supabase.com and the project's page. A free project pauses after 7 days without use: resume it there. Over its free
500 MB: `TODO.md`, More room in the database. Nothing here needs a restart: connections come back by themselves.
**Its data is lost or wrong:** `infra/README.md`, Supabase is lost. Stop every server that writes first, Azure and GCP too.

## A bad release

```sh
infra/ship.sh rollback <commit> --dry   # what it would do; changes nothing
infra/ship.sh rollback <commit>         # the last good commit: git log, or /health's release from before
```

It needs `infra/.env.ship`, Docker, and the GitHub and Cloudflare logins, not a clean checkout. In order it puts that commit's build back
on Pages, points the image's `:latest` at that commit's, calls each of `DEPLOY_HOOKS`, then waits up to 15 minutes for each
server and the app. Home and GCP look for a new image every 5 minutes. To look now: `sh infra/update.sh` at home,
`sh ~/breader/infra/gcp/update.sh` on the GCP VM.

- **A deploy hook that refuses stops it there**, as it does a ship (Render's old one answered 409 on 2026-12-16 and 12-18). The app and the
  image are back by then: check `/health` by hand. After a ship that stopped there: `npm run ship -- app live`.
- **Home is off:** the wait fails after 15 minutes. The app is back, and home takes the older image once it's on.
- **The database stays as it is.** Migrations only add, so older code runs on it.
- **The servers' checkouts stay on the newer `compose.yml`.**
- **Azure isn't moved.** Set `IMAGE` in `infra/azure/.env.sg` to `ghcr.io/anubhav-qt/breader-server:<the full 40-character commit>`
  (`git rev-parse <commit>`), then deploy it as below. After the next good ship put `:latest` back and deploy again, or Azure stays on the old one.
- The next `infra/ship.sh` ships `dev` again: fix or revert the cause there first.

## The standby is old, or won't wake

**Shows as:** `ship.sh live` says "standby is stale", the admin page says "Azure woken but not answering", or home is away and manga won't open.

- **Old:** `az login --use-device-code --tenant <Breader's tenant>` (still refused with AADSTS530035: `TODO.md`), then `sh infra/azure/deploy.sh sg southeastasia`, then check `az1.`'s `/health`. It has been seen to take the newest
  `:latest` at a wake too; don't count on it.
- **Won't wake:** `az containerapp revision list -n breader-api -g breader-sg -o table` (its Suwayomi is `breader-sw`), then
  `az containerapp revision restart -n breader-api -g breader-sg --revision <name>`.
- **The watcher,** on the AWS machine: `systemctl list-timers breader-watch.timer`, `journalctl -u breader-watch --since -1h`, and
  `cat ~/.breader-watch` (home's misses in a row). What it wakes is `WAKE_URLS` in `~/breader/infra/aws/.env`.
- **Its Suwayomi has no sources:** `sh infra/azure/suwayomi.sh sg` sets it up again, with the scripts at `dev`'s newest pushed commit.

## GCP is away

**Shows as:** `gcp.` doesn't answer, or its `/health` says `"near":true` (its month's egress is nearly used).
**By itself:** the app uses home. Near its limit it comes back with the new month.
**Do:** on the VM, `docker compose -f ~/breader/infra/gcp/compose.yml ps` and `up -d`; `sudo systemctl restart cloudflared` for its tunnel.
A count that jumped by itself: `docs/incidents/2026-12-16.md`.

## Cloudflare or R2 is in trouble

- **Cloudflare is down:** the app, home and GCP are unreachable together. Devices that have opened Breader before still open it and the books
  they hold. Watch cloudflarestatus.com; there's no way round it.
- **R2 is slow or away:** books already on a device open, others don't download, uploads wait. Manga pages come from the server instead.
- **Files are gone from R2:** the worker puts back what's missing once a day; Health › Missing files check › Run now does it at once. A whole bucket:
  `infra/README.md`, R2 is lost.
- **The app is broken but the servers are fine:** a bad release, above.

## Suwayomi or a manga site is down

- **One site:** nothing to do. Its copies are marked down, the app reads the next best copy, and home tries one page an hour until it's back.
  An extension's fix comes with the daily update; Health › Manga sources update › Run now fetches it at once.
- **Every site but MangaDex:** home's Suwayomi. `docker compose -f infra/compose.yml ps suwayomi suwayomi-relay`, `logs --tail 100 suwayomi`, then
  `restart suwayomi`. It may use 2 GB, and past that only it restarts.
- **Sources vanished after a restart:** its store's address has moved, as on 2026-12-16. It's `EXTENSION_STORES` in every compose file,
  `infra/azure/suwayomi.sh` and `infra/azure/suwayomi/start.sh`.

## The marker or the worker is stuck

The admin page's Health says which:

| It says | Do |
| --- | --- |
| ThinkPad worker silent | home is off, or `docker compose -f infra/compose.yml restart worker` |
| AI marker frozen | the same restart: it saves each book's step first and carries on after |
| AI marker stopped, starting again | wait a minute; the line of the crash is shown for 15 |
| AI marker off | no NVIDIA key opens with this `ADMIN_TOKEN`: `infra/README.md`, The marker |
| a call silent for long | Marker › the book › Stop call; another model is asked |
| a job "failing" | its error is under its name; Run now once the cause is gone |

`docker compose -f infra/compose.yml logs --since 1h worker` has every step with its time. Never run the marker on a second machine.

## Getting a backup back

Which dump holds what, and the steps: `infra/README.md`, Supabase is lost. Proving that the key opens a backup: Restore drill with the key,
there. Without the key file from the password manager no backup can be opened.
