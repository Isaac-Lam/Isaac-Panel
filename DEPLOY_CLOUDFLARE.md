# AnGe-Panel 部署到 Cloudflare Workers

本文说明如何把本仓库部署到你自己的 Cloudflare 账号。仓库里的 `wrangler.toml` 使用占位的 D1 / KV id，不能直接用于生产发布。真正的 `wrangler deploy` 请在你自己的账号上执行；本文档的验证只使用 `wrangler deploy --dry-run`。

## 1. 准备

- 安装 Node.js 22 与 pnpm。
- 安装并登录 Wrangler：`pnpm --dir worker exec wrangler login`。
- Worker 源码在 `worker/`，配置模板是仓库根目录的 `wrangler.toml.example`。

## 2. 复制配置

```bash
cp wrangler.toml.example wrangler.toml
```

`wrangler.toml` 里已经声明：

- Worker 入口：`worker/src/index.ts`
- 静态资源：`[assets] directory = "./dist"`，`binding = "ASSETS"`，`not_found_handling = "single-page-application"`，`run_worker_first = true`（`/api/*` 先进入 Worker，其余走静态资源）
- D1 绑定 `DB`，迁移目录 `worker/migrations`
- R2 绑定 `BUCKET`（对象键为 `uploads/...`，对外路径 `/uploads/*`）
- KV 绑定 `KV`（会话、登录限流、验证码、图标缓存）

## 3. 创建 D1、KV、R2 并替换占位 id

```bash
pnpm --dir worker exec wrangler d1 create ange-panel
pnpm --dir worker exec wrangler kv namespace create ange-panel-kv
pnpm --dir worker exec wrangler r2 bucket create ange-panel-uploads
```

把命令输出里的 `database_id` 和 KV `id` 写进 `wrangler.toml`，替换现在的全 0 占位值。R2 只需要 `bucket_name = "ange-panel-uploads"` 与上面创建的桶名一致。

然后执行迁移（在你的账号上，针对真实 database_id）：

```bash
pnpm --dir worker exec wrangler d1 migrations apply ange-panel --remote
```

本地核对可以用 `--local`。迁移文件是 `worker/migrations/0001_init.sql`，包含 User、SystemSetting、ItemIcon、UserConfig、File、ItemIconGroup、ModuleConfig、Notice 这 8 张表。Worker 在第一次 API 请求时也会执行同一份 `CREATE TABLE IF NOT EXISTS`，重复执行是安全的。

不要把 `seed/` 或 `uploads/` 打进 Worker 脚本。种子数据大约 25MB，免费版脚本上限是 3MB。图标和上传文件走 R2，不走脚本包。

## 4. 构建顺序

静态资源来自仓库根目录的 `dist/`。部署前需要有这份前端产物：

```bash
pnpm install
pnpm run build
```

`pnpm run build` 仍是原来的前端脚本（`vue-tsc` + Vite），不会改 Worker。Cloudflare 静态资源绑定读取的是 `./dist`，所以顺序是：先 `pnpm run build`，再 `wrangler deploy`。

本仓库已经提交了一份 `dist/`，可直接被 Worker 引用。若你改了 `src/` 下的 Vue 源码，需要重新执行 `pnpm run build` 之后再部署，否则线上仍是旧的 `dist/`。

## 5. 可选环境变量

不要把密码和密钥写进 `wrangler.toml`。用 secret：

```bash
pnpm --dir worker exec wrangler secret put ADMIN_USERNAME
pnpm --dir worker exec wrangler secret put ADMIN_PASSWORD
pnpm --dir worker exec wrangler secret put SESSION_SECRET
pnpm --dir worker exec wrangler secret put RESEND_API_KEY
pnpm --dir worker exec wrangler secret put RESEND_FROM
```

行为：

- `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 必须成对设置。数据库里还没有任何用户时，用这一对创建管理员。
- 两者都未设置时，第一次初始化创建 `admin` / `admin`，并在 `POST /api/user/getInfo` 里返回 `passwordChangeRequired: true`。请登录后立刻修改密码。再次初始化不会重置已经改过的密码。
- `SESSION_SECRET` 可选。设置后，会话值仍是 `v2|{unix}|{bToken}`，另外用该密钥做 HMAC。不设置时会话仍然可用，初始化说明会记下“未配置”。
- 邮件只保留可选的 Resend HTTP 钩子。`RESEND_API_KEY` 或 `RESEND_FROM` 任一未设置时，不会访问 `api.resend.com`，结果为 `{ sent: false, reason: "unconfigured" }`。不要配置付费邮件以外的发送通道；未配置就跳过。

## 6. 先 dry-run，再由你自己发布

在仓库根目录：

```bash
pnpm --dir worker exec tsc --noEmit -p tsconfig.json
pnpm --dir worker test
WRANGLER_SEND_METRICS=false pnpm --dir worker exec wrangler deploy --dry-run --config ../wrangler.toml
```

`wrangler deploy --dry-run` 只打包并打印绑定，不会发布。确认脚本体积远小于 3MB，且包内没有 `seed/`、`uploads/` 路径后，再在你自己的 Cloudflare 账号执行：

```bash
pnpm --dir worker exec wrangler deploy --config ../wrangler.toml
```

`system/update/apply` 在 Workers 上固定失败，不能在线升级二进制。面板、上传、站点图标、Iconify、igoutu 都由这个 Worker 提供。登录头是 `token`，不是 `Authorization`。

## 7. 和 Go 版不一致的地方

- 新密码是 PBKDF2-SHA256。旧的 bcrypt 和三重 MD5 仍可登录，成功后升级为 PBKDF2。
- 站点图标会拒绝回环、链路本地、元数据地址，以及 RFC1918 私网地址。Go 版故意保留 RFC1918，便于访问家里的 NAS。Workers 按本阶段要求拒绝私网。
- 上游抓取超时是 5 秒，HTML 体上限 512KB。失败时返回 JSON 错误（HTTP 200，`code: -1`），不会变成 HTTP 500。
- 预览接口 `GET /api/panel/icon/site|igoutu|iconify/preview/...` 和 `POST /api/notice/getListByDisplayType` 保持不登录即可访问。
