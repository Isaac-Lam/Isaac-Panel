# Stages 2–4 notes

Stages 2, 3, and 4 are on the same branch as Stage 1 (`cursor/cf-worker-stage1-afe7`) and the same pull request. No production deploy. No paid API calls.

## What landed

- Panel APIs: item groups and items (edit, deletes, sort, batch sort, addMultiple, import append/overwrite, public lists, private groups), `userConfig` set/get, `moduleConfig` save/getByName.
- Backup: `POST /api/panel/backup/export` returns the frontend ZIP (`backup.json` inside, format `ange-panel-backup`). `?format=json` returns the same manifest in the JSON envelope. Import accepts the multipart fields `file`, `mode`, `importIcons`, `importStyle`, including a ZIP named `.json`.
- Files: `uploadImg`, `uploadFiles` (max 20), `getList`, `deletes`. Bytes go to R2 `BUCKET` under `uploads/YYYY/M/D/<random><ext>`. `/uploads/*` is served from R2 with `nosniff`, `max-age=86400`, and a CSP sandbox on SVG. Extensions are the Go whitelist. Magic bytes and a script check reject bad SVG. Paths are generated; `..` is rejected.
- siteIcon / getSiteFavicon: fetch + HTMLRewriter when the runtime provides it, otherwise the same link/title scan. SSRF allows only http/https and rejects loopback, link-local, metadata, CGNAT, and RFC1918, including DNS answers. Timeout 5s, HTML limit 512KB. Failures stay on the JSON envelope (HTTP 200, `code: -1`).
- Iconify and igoutu search/download are proxied and cached in KV. Preview GETs stay unauthenticated and return the proxied bytes with nosniff; SVG previews also get the sandbox CSP. A cache miss that cannot be fetched is 404, not a placeholder SVG.
- `DEPLOY_CLOUDFLARE.md` is the Chinese deploy guide.

## Source vs this stage

- Go siteIcon keeps RFC1918 on purpose (home NAS). This stage rejects RFC1918, as requested for Workers, and records that difference here.
- Go upstream timeouts are longer (about 8–10s). Workers fetches use 5 seconds.
- Go `ErrorDataNotFound` is still code `-1` / `Server error`, not 1202. Group delete of the last group uses code `1201` and the Go message `At least one must be retained`.
- `loginConfig.register` remains the Go object, not the boolean in `src/api/index.ts`.
- Preview routes are still unauthenticated. The Stage 1 test that expected a placeholder 200 SVG now checks that those GETs are not an auth failure (`code` 1000). Missing upstream content is 404.

## Commands

`pnpm run build` used pnpm 8.15.9 because the committed lockfile is lockfileVersion 6. It succeeded (`build_exit:0`, vite 4.2.0, 2762 modules). The build rewrites `dist/`. Those generated files were restored afterward so this PR does not replace the committed frontend bundle. Deploy still expects `./dist` to exist; see `DEPLOY_CLOUDFLARE.md`.

Worker `tsc` first failed after the frontend `node_modules` appeared (`tsc_exit:2` in `worker/src/app.ts`, two `Request` types). `ASSETS.fetch` now casts `c.req.raw as never`. The follow-up check is:

```text
$ pnpm --dir worker exec tsc --noEmit -p tsconfig.json
tsc_exit:0
```

Vitest (Stage 1 cases included):

```text
$ pnpm --dir worker test
Test Files  10 passed (10)
Tests  27 passed (27)
vitest_exit:0
```

Dry-run, no secrets, placeholder D1/KV ids:

```text
$ WRANGLER_SEND_METRICS=false ./worker/node_modules/.bin/wrangler deploy --dry-run --outdir /tmp/ange-stage24-dry --config wrangler.toml
Total Upload: 302.29 KiB / gzip: 71.07 KiB
Bindings: KV, D1 DB ange-panel, R2 BUCKET ange-panel-uploads
--dry-run: exiting now.
wrangler_exit:0

$ wc -c /tmp/ange-stage24-dry/index.js
305279 /tmp/ange-stage24-dry/index.js
```

`seed/` does not appear in that script. The `uploads/` strings are the R2 key prefix the Worker writes (`uploads/YYYY/M/D/...`) and the `/uploads/*` route. The repo `uploads/` directory is not imported. 302 KiB is under the 3MB limit.

## Deferred

None of the Stage 2–4 route groups were left as stubs. Live Iconify/igoutu/site fetches depend on the network at runtime; tests inject `ICON_FETCH` and `DNS_LOOKUP`. Resend stays optional and is not called unless both secrets are set. Online update apply stays disabled.
