# Stage 1 notes — AnGe-Panel on Cloudflare Workers

Stage 1 adds a TypeScript + Hono Worker beside the existing Vue app. It does not change the Vue UI. `pnpm run build` is still the Vite frontend build.

本阶段在现有 Vue 应用旁边增加 TypeScript + Hono Worker，不改 Vue 界面。`pnpm run build` 仍是原来的 Vite 前端构建。

## What landed / 本阶段包含

- `worker/` strict TypeScript Worker (`strict: true`) and root `wrangler.toml` / `wrangler.toml.example`.
- D1 schema `worker/migrations/0001_init.sql` for the 8 AutoMigrate tables: `user`, `system_setting`, `item_icon`, `user_config`, `file`, `item_icon_group`, `module_config`, `notice`, including soft-delete columns and the indexes declared on the Go models.
- Bindings declared for later stages: D1 `DB`, R2 `BUCKET` (`/uploads/*` is not implemented yet), KV `KV`, static assets `ASSETS` from `./dist` with SPA fallback. `run_worker_first = true` so `/api/*` is handled by the Worker.
- Auth header is `token` (session cToken). `Authorization` is ignored.
- Session value stored in KV as `v2|{unix}|{bToken}` with no automatic expiry. Login returns the cToken as `data.token`.
- `LoginInterceptor`, `PublicModeInterceptor`, and `AdminInterceptor` (`role == 1`).
- Routes: `POST /api/login`, `POST /api/logout`, user `getInfo` / `updatePassword` / `updateInfo` / `getReferralCode` / `getAuthInfo`, openness `loginConfig` / `getDisclaimer` / `getAboutDescription`, `POST /api/about`, `POST /api/system/update/check`, `POST /api/system/update/apply` (disabled), `POST /api/system/extension/latest` (static fallback, no GitHub call), `GET /api/captcha/getImageByCaptchaId/:id/:w/:h`, and `panel/users/*` for admin permission checks.
- `POST /api/notice/getListByDisplayType` stays unauthenticated. Icon preview GET routes stay unauthenticated and return a placeholder SVG until the icon stage.
- Login rate limit: `CF-Connecting-IP` + username, and username-only. 15-minute window, 10 / 20 failures, stored in KV.
- New password hashes are Web Crypto PBKDF2-SHA256 (`pbkdf2$sha256$100000$salt$hash`, fits `varchar(128)`). Existing bcrypt (`$2a$` / `$2b$` / `$2y$`) and legacy triple-MD5 still verify, then upgrade to PBKDF2 on a successful login.
- `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `SESSION_SECRET`. If the admin pair is unset, the first empty database creates `admin` / `admin` and `getInfo.passwordChangeRequired` is true until that password changes. Init is idempotent.
- Optional Resend hook: `sendEmail` in `worker/src/mail.ts`, also hung off the Worker default export so the bundle keeps it. If `RESEND_API_KEY` or `RESEND_FROM` is unset, it returns `{ sent: false, reason: 'unconfigured' }` and does not call the network. No paid API is called.
- `/admin/...` dead paths from `src/api/index.ts` are not implemented.
- Global security headers follow the Go middleware (nosniff, Referrer-Policy, Permissions-Policy, `X-Frame-Options: SAMEORIGIN`, COOP, CORP, and a baseline CSP).

## Deferred / 延后

- Panel business: item icons, groups, favorites/sites, `userConfig` set/get, backup import/export.
- R2 file upload, siteIcon, iconify, and igoutu implementations (bindings and unauthenticated preview stubs only).
- Example `seed/` content. It is not imported and is not in the Worker bundle.
- Online self-update. `system/update/apply` always fails closed on Workers.
- Live browser-extension release lookup.

## Source vs inventory / 与盘点不一致时以源码为准

1. Go `VerifyPassword` sets `needsUpgrade` only for triple-MD5. Stage 1 also upgrades a matching bcrypt hash to PBKDF2, because new hashes must be PBKDF2.
2. Go's first admin is bcrypt. Stage 1 hashes that initial password with PBKDF2. Old bcrypt and triple-MD5 rows still log in.
3. `ErrorParamFomat` returns code `-1`, not `1400`. `ErrorDataNotFound` calls `ErrorByCode(-1)`, so a missing record is `-1` / `Server error`, not `1202`.
4. `1001` is not in `ErrorCodeMap`. A missing or unparsable session uses `ErrorByCode(1001)` and the message is `Server error`. A session whose user row is gone uses `login.err_token_expire`. The checked-in `lang/*.ini` files only contain `[lang_info]`, so that message is empty. `AdminInterceptor` uses `common.no_access`, which is also empty, rather than the ErrorCodeMap sentence for `1005`.
5. `openness/loginConfig` returns `register` as `{ emailSuffix, openRegister }`. `src/api/index.ts` types `register` as `boolean`. The Worker follows the Go struct.
6. `GET /api/captcha/getImageByCaptchaId/:id/:w/:h` is not registered in the Go router. Stage 1 adds it (pure SVG, answer in KV for 5 minutes, deleted on the first check).
7. Deleting the last enabled admin returns `1201`. Demoting the last enabled admin returns code `-1` and `At least one administrator must be retained`. That split is what `users.go` does.
8. `about.runtimeEnv` is `cloudflare-workers` and `canSelfUpdate` is always false. Go would report `GOOS` and allow self-update only on native Linux / OpenWrt.
9. Login throttling matches the 15-minute / 10 / 20 thresholds, but the counters live in KV instead of the process-local maps. The client IP is `CF-Connecting-IP` (fallback `0.0.0.0`).

## Commands / 命令输出

Recorded after the final tree, from `/workspace`. No production deploy. Placeholder D1/KV ids. No secrets.

```text
$ pnpm --dir worker exec tsc --noEmit -p tsconfig.json
tsc_exit:0

$ pnpm --dir worker test

> ange-panel-worker@ test /workspace/worker
> NODE_OPTIONS='--disable-warning=ExperimentalWarning' vitest run


 RUN  v2.1.9 /workspace/worker

stderr | test/login.test.ts > login and session > default admin logs in with code 0 and a session cToken
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/init.test.ts > idempotent initialization > empty database creates admin/admin once and does not reset a changed password
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/rateLimit.test.ts > login rate limit > 11th failure from the same IP and username is rejected for 15 minutes
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/login.test.ts > login and session > wrong password and unknown user both return 1003
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/rateLimit.test.ts > login rate limit > 21st failure for the same username is rejected even from a new IP
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/rateLimit.test.ts > login rate limit > a successful login clears both failure windows
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/login.test.ts > login and session > disabled account returns 1004 and does not issue a session
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/login.test.ts > login and session > auth reads the token header and ignores Authorization
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

 ✓ test/init.test.ts (3 tests) 127ms
stderr | test/login.test.ts > login and session > missing token is 1000 and an unknown or logged-out token is 1001
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/login.test.ts > login and session > login captcha returns 1101 then 1102, and a matching one-time code can log in
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/login.test.ts > login and session > legacy triple-MD5 and bcrypt passwords upgrade to PBKDF2 after a successful login
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

 ✓ test/login.test.ts (7 tests) 262ms
 ✓ test/rateLimit.test.ts (4 tests) 330ms
stderr | test/permission.test.ts > permission isolation > non-admin is rejected with 1005 and admin can list users
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

stderr | test/permission.test.ts > permission isolation > dead /admin paths from the Vue client are not implemented
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

 ✓ test/permission.test.ts (2 tests) 114ms
stderr | test/public.test.ts > public system routes > about, disclaimer, and unauthenticated notice and preview routes stay open
AnGe-Panel: created the default admin account. Change its password before exposing this panel.

 ✓ test/public.test.ts (2 tests) 31ms
 ✓ test/password.test.ts (3 tests) 77ms

 Test Files  6 passed (6)
      Tests  21 passed (21)
   Start at  14:35:26
   Duration  856ms (transform 194ms, setup 0ms, collect 537ms, tests 941ms, environment 1ms, prepare 255ms)

vitest_exit:0

$ WRANGLER_SEND_METRICS=false ./worker/node_modules/.bin/wrangler deploy --dry-run --outdir /tmp/ange-stage1-dry --config wrangler.toml

 ⛅️ wrangler 3.114.17 (update available 4.171.0)
------------------------------------------------

▲ [WARNING] The version of Wrangler you are using is now out-of-date.

  Please update to the latest version to prevent critical errors.
  Run `npm install --save-dev wrangler@4` to update to the latest version.
  After installation, run Wrangler with `npx wrangler`.


Total Upload: 217.39 KiB / gzip: 49.99 KiB
Your worker has access to the following bindings:
- KV Namespaces:
  - KV: 00000000000000000000000000000000
- D1 Databases:
  - DB: ange-panel (00000000-0000-0000-0000-000000000000)
- R2 Buckets:
  - BUCKET: ange-panel-uploads
--dry-run: exiting now.
wrangler_exit:0

$ wc -c /tmp/ange-stage1-dry/index.js
218344 /tmp/ange-stage1-dry/index.js
```

`rg` on the dry-run `index.js` found `https://api.resend.com/emails` (the reserved hook) and no `seed/` or `uploads/` path strings. The schema SQL emitted next to the script is 4266 bytes. The Worker script is about 217 KiB, under the 3MB limit. `seed_bytes` from the inventory (26052643) are not in the bundle.

Wrangler 3.114 lists KV, D1, and R2 in that summary. Static assets stay in the `[assets]` block (`binding = "ASSETS"`, `directory = "./dist"`, `not_found_handling = "single-page-application"`). This was a dry run only.
