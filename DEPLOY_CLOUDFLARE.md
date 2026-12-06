# AnGe-Panel 部署到 Cloudflare Workers（免费版）

本文只面向 **Workers Free**。仓库里的 `wrangler.toml` 使用占位 D1 / KV id，不能直接用于生产。真正的 `wrangler deploy` 请在你自己的账号上执行。本文的验证只用 `wrangler deploy --dry-run`。

限额以 Cloudflare 当前文档为准：

- [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Worker script routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
- [Wrangler v3 到 v4](https://developers.cloudflare.com/workers/wrangler/migration/update-v3-to-v4/)

## 1. 免费版限额

| 项目 | Workers Free |
| --- | --- |
| 每次 HTTP 请求的 CPU | **10 ms**。等待 D1、KV、R2、`fetch` 的时间不算 CPU |
| 请求数 | **100,000 / 天**（UTC 午夜重置）。超出后是 Error 1027 |
| 子请求 | **50 / 请求**（`fetch`、D1、KV、R2 都算） |
| D1 查询 | **50 / 请求**。一次 `db.batch()` 只算 1 次查询 |
| 内存 | **128 MB** / isolate |
| Worker 体积 | **64 MiB 未压缩**。gzip 只是参考，不再是限额。2026-09-04 之前的 3 MB 压缩上限已经取消 |
| 启动时间 | **1 秒** |
| 静态资源 | **20,000** 个文件，单个 **25 MiB** |
| D1 | 账号最多 **10** 个数据库，单个最大 **500 MB** |

不要在 `wrangler.toml` 里写 `limits.cpu_ms`。提高 CPU 时间是付费版能力，免费版固定 10 ms。

## 2. 为免费版做的取舍

### 密码

新密码是 `pbkdf2$sha256$10000$<salt>$<hash>`。迭代次数写在哈希里。

2026-12-06 在开发机上用 Node 的 `crypto.subtle` 测了 8 次：10,000 次迭代中位数 **1.64 ms**，最大 **1.82 ms**。D1 / KV 的等待不计入 CPU。按边缘 CPU 最多比这台机器慢 3 倍估计，PBKDF2 大约 5 ms，登录请求里还剩大约一半的 10 ms 给 JSON、HMAC 和其余 JavaScript。

这比 OWASP 建议的 600,000 次弱很多。数据库一旦被拷走，离线破解会更容易。在线猜测仍受登录限流约束。如果登录在免费版上返回 Error 1102（`exceededCpu`），把 `worker/src/password.ts` 里的 `PBKDF2_ITERATIONS` 再降低，并重新跑测试。

旧的三重 MD5 仍然可以登录，成功后升级成上面的 PBKDF2。

**bcrypt（`$2a$` / `$2b$` / `$2y$`）和迭代次数高于 10,000 的 PBKDF2 不会被计算。** 成本 10 的 bcrypt 在这台机器上单次比较大约 63–72 ms，放进请求里几乎一定会触发 1102。登录接口直接返回 HTTP 200、`code: 1008`，提示按本文重置密码。密码列不会被改写，也不会记成一次密码错误。

### 静态资源不占用 Worker 请求

`run_worker_first` 是路由数组，不是 `true`：

```toml
run_worker_first = [ "/api/*", "/uploads/*" ]
```

只有这两个前缀进入 Worker。`./dist` 里的页面、JS、CSS 由静态资源直接返回，不计入那 10 万次请求，也不消耗 10 ms CPU。数组写法需要 **Wrangler 4.20 或更新**。本仓库的 `worker/package.json` 使用 **wrangler 4.171.0**。

`true` 会让每一次静态文件请求都先跑 Worker。免费版不要改回 `true`。

`dist/_headers` 给静态文件补上原来由 Worker 添加的安全响应头。重新构建 `dist/` 时要保留这个文件。

### 其它预算

- 排序、批量添加、导入、删除用户都改成 `db.batch()`，避免一条 SQL 一次子请求。单次导入最多 1000 个分组和图标，单次删除最多 40 个账号、20 个文件。
- 上传请求拒绝 `Content-Length` 或文件合计超过 **24 MB**。单张图片仍然最大 10 MB。`GET /uploads/*` 在 R2 对象带 `body` 时直接流式返回，避免再把整个文件拷进内存。
- 备份 ZIP / JSON 超过 **8 MB** 会拒绝。
- 站点图标候选最多再抓 8 张图。Iconify / igoutu 搜索是一次上游请求加 KV，不会按每条结果再发子请求。

## 3. 准备

- Node.js 22 与 pnpm。Wrangler 4 不支持 Node.js 16。
- 使用仓库里的 Wrangler，不要用全局的旧 Wrangler 3：

```bash
pnpm --dir worker exec wrangler --version
pnpm --dir worker exec wrangler login
```

应看到 `4.171.0` 或同一主版本的更新版本。Worker 源码在 `worker/`，配置模板是仓库根目录的 `wrangler.toml.example`。

## 4. 复制配置并替换占位 id

```bash
cp wrangler.toml.example wrangler.toml
```

已声明的绑定：

- 入口：`worker/src/index.ts`
- 静态资源：`[assets] directory = "./dist"`，`binding = "ASSETS"`，`not_found_handling = "single-page-application"`，`run_worker_first = [ "/api/*", "/uploads/*" ]`
- D1 绑定 `DB`，迁移目录 `worker/migrations`
- R2 绑定 `BUCKET`（对象键 `uploads/...`，对外路径 `/uploads/*`）
- KV 绑定 `KV`（会话、登录限流、验证码、图标缓存）

创建资源（这些是账号 API，不是数据读写）：

```bash
pnpm --dir worker exec wrangler d1 create ange-panel
pnpm --dir worker exec wrangler kv namespace create ange-panel-kv
pnpm --dir worker exec wrangler r2 bucket create ange-panel-uploads
```

把输出里的 `database_id` 和 KV `id` 写进 `wrangler.toml`，替换全 0 占位值。R2 只要求 `bucket_name = "ange-panel-uploads"` 与桶名一致。免费版账号最多 10 个 D1 数据库，不要多建。

Wrangler 4 的 D1 命令默认打到本地库。要对着你的账号执行迁移时必须加 `--remote`：

```bash
pnpm --dir worker exec wrangler d1 migrations apply ange-panel --remote --config ../wrangler.toml
```

本地核对用 `--local`。迁移文件是 `worker/migrations/0001_init.sql`。Worker 在第一次 API 请求、且还没有 `user` 表时，也会执行同一份 `CREATE TABLE IF NOT EXISTS`。

不要把 `seed/` 打进 Worker 脚本。种子数据大约 26 MB。图标和上传文件走 R2。

## 5. 前端产物

静态资源来自仓库根目录已经提交的 `dist/`。优先直接部署这份产物。

`src/` 下的 Vite 工程和当前 3005 界面不是同一套。不要为了部署随意执行 `pnpm run build`，否则可能用旧界面覆盖 `dist/`，并丢掉 `dist/_headers`。如果确实重新构建了，请把 `dist/_headers` 放回去再部署。

## 6. 密钥

不要把密码和密钥写进 `wrangler.toml`。用 secret。`wrangler secret put` 会立刻创建并发布一个新版本：

```bash
pnpm --dir worker exec wrangler secret put ADMIN_USERNAME
pnpm --dir worker exec wrangler secret put ADMIN_PASSWORD
pnpm --dir worker exec wrangler secret put SESSION_SECRET
pnpm --dir worker exec wrangler secret put RESEND_API_KEY
pnpm --dir worker exec wrangler secret put RESEND_FROM
```

- `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 必须成对设置。库里还没有用户时，用这一对创建管理员。
- 两者都未设置时，第一次初始化创建 `admin` / `admin`，并在 `POST /api/user/getInfo` 里返回 `passwordChangeRequired: true`。登录后立刻改密码。再次初始化不会重置已经改过的密码。
- `SESSION_SECRET` 可选。设置后会话值仍是 `v2|{unix}|{bToken}`，另外用该密钥做 HMAC。
- `RESEND_API_KEY` 或 `RESEND_FROM` 任一未设置时，不会访问 `api.resend.com`。

## 7. 先 dry-run，再自己发布

在仓库根目录：

```bash
pnpm --dir worker exec tsc --noEmit -p tsconfig.json
pnpm --dir worker test
WRANGLER_SEND_METRICS=false pnpm --dir worker exec wrangler deploy --dry-run --config ../wrangler.toml
```

`--dry-run` 只打包并打印绑定，不会发布。确认：

- `Total Upload` 远小于 64 MiB（当前大约 200 KiB 量级）
- 绑定里有 `KV`、`DB`、`BUCKET`、`ASSETS`
- 包内没有 `seed/`

然后在你自己的账号执行：

```bash
pnpm --dir worker exec wrangler deploy --config ../wrangler.toml
```

`system/update/apply` 在 Workers 上固定失败，不能在线升级二进制。登录头是 `token`，不是 `Authorization`。

## 8. 重置 bcrypt 或过贵的旧哈希

登录返回 `code: 1008` 时，在本机生成一个 10,000 次迭代的新哈希（不要把明文密码写进仓库）：

```bash
pnpm --dir worker exec node --experimental-strip-types --input-type=module -e "import { hashPassword } from './src/password.ts'; console.log(await hashPassword(process.argv[1]))" -- '在这里写新密码'
```

把打印出的整行哈希放进 SQL。Wrangler 4 必须加 `--remote`，否则只会改本地库。哈希用单引号包住，避免 shell 展开 `$`：

```bash
pnpm --dir worker exec wrangler d1 execute ange-panel --remote --config ../wrangler.toml --command "UPDATE user SET password = '这里粘贴 pbkdf2 哈希', token = '' WHERE username = 'admin';"
```

`token` 清空后，旧会话失效。然后用新密码登录。

## 9. 和 Go 版不一致的地方

- 新密码是 10,000 次 PBKDF2-SHA256。三重 MD5 仍可登录并升级。bcrypt 必须按上一节重置。
- 站点图标会拒绝回环、链路本地、元数据地址，以及 RFC1918 私网地址。Go 版故意保留 RFC1918。Workers 版拒绝私网。
- 上游抓取超时是 5 秒，HTML 体上限 512 KB。失败时返回 JSON 错误（HTTP 200，`code: -1`）。
- 预览接口 `GET /api/panel/icon/site|igoutu|iconify/preview/...` 和 `POST /api/notice/getListByDisplayType` 保持不登录即可访问。
