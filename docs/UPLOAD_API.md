# AI 上传与发布 API

基础路径：`/api/publisher/v1`。接口供本地、其他机器或 AI 客户端经 HTTPS 调用，不依赖后台登录 Cookie。既有后台接口继续独立工作。

## 入口

- `GET /api/publisher/v1/schema`：当前接口契约、必填字段、可选字段、枚举、大小限制，无需令牌。
- `GET /api/publisher/v1/skill`：可安装的 SKILL.md。
- `GET /api/publisher/v1/client.mjs`：配套 Node 22+ 客户端。
- `GET /api/publisher/v1/capabilities`：认证后查看当前令牌的项目、操作、字段和有效期。

仓库里的 skill 源文件：[SKILL.md](skills/fennec-share-upload/SKILL.md)，客户端：[upload.mjs](skills/fennec-share-upload/scripts/upload.mjs)。部署时需要保留 docs/skills 目录；现有部署打包脚本会包含它。服务端既支持源码运行也支持 dist 运行时读取这些文件。

安装 skill：在目标 AI 的 skill 目录创建 `fennec-share-upload/`，保存 SKILL.md；在其 scripts/ 下保存 upload.mjs。Codex 默认是 `~/.codex/skills/fennec-share-upload/`。本机开发时可以从仓库复制这两个文件，无需把凭据放进 skill。

## 令牌管理

管理员可在 admin 页面管理令牌，也保留 CLI 签发和撤销。新令牌为支持复制保存原文及 SHA-256。未签发令牌时写 API 不可用。令牌支持限定 slug 列表，或用 allProjects:true 授权包括未来项目在内的全项目范围。

创建策略 policy.json（expiresAt 填真实的未来时间）：

```json
{
  "name": "发布 my-tool 的 AI",
  "projects": ["my-tool"],
  "scopes": ["read", "create", "metadata", "web", "downloads", "media", "releases"],
  "editableFields": ["title", "summary", "description", "categories", "tags", "displayVersion", "published"],
  "expiresAt": "2030-01-01T00:00:00Z"
}
```

按任务减少权限，例如仅更新已有下载包可以使用 scopes `["read", "downloads"]` 和 editableFields `[]`。需要创建项目时，editableFields 至少包含 title、summary、categories；其他提交的元信息同样受字段白名单限制。令牌有 published 字段权限并不代表用户授权了本次上架。

在与服务端相同的 DATA_DIR 下执行：

```bash
DATA_DIR=/home/ubuntu/fennec-share-data node dist/tools/publisher-token.js issue --policy /安全位置/policy.json --out /安全位置/token.txt
DATA_DIR=/home/ubuntu/fennec-share-data node dist/tools/publisher-token.js list
DATA_DIR=/home/ubuntu/fennec-share-data node dist/tools/publisher-token.js revoke --id <签发时返回的id>
```

Windows PowerShell 设置 `$env:DATA_DIR = 'D:\实际数据目录'` 后运行相同的 Node 命令。`--out` 必须是不存在的新文件，避免覆盖现有凭据；CLI 不将令牌明文输出到终端。把该文件通过自己的安全渠道提供给获准的 AI。不要放进仓库、发布包或项目资源目录。签发和撤销都复用数据写锁，并原子更新令牌登记文件。

## 项目与内容接口

| 方法与路径（相对基础路径） | 权限 | 用途 |
| --- | --- | --- |
| GET /projects | read | 只列出获准项目，包括草稿 |
| GET /projects/:slug | read | 当前信息、版本、文件哈希 |
| POST /projects | create + 字段白名单 | 创建草稿；必填 slug/title/summary/categories |
| PATCH /projects/:slug | metadata + 字段白名单 | 只修改请求中明确提交的字段 |
| GET /projects/:slug/releases | read | 发布与编辑历史 |
| POST /projects/:slug/releases | releases + 内容权限 | ZIP 整包原子发布，可 dryRun |
| PUT /projects/:slug/web | web | 原 HTML/ZIP 试玩包 |
| PUT /projects/:slug/downloads | downloads | 带平台和版本的原始下载文件 |
| PUT /projects/:slug/cover | media | 替换真实封面 |
| POST /projects/:slug/screenshots | media | 追加真实截图 |

每次写操作都需 `Authorization: Bearer <token>`；所有二进制上传都需 `X-Content-SHA256`。文件名、版本、alt 用 encodeURIComponent 编码传头部。完整 JSON 类型、请求头和限额以 schema 为准。未知元信息字段、错误类型、非法 slug、越权项目/操作/字段会被拒绝。

未暴露删除、回滚、后台密码修改、任意服务器路径读取、服务配置接口。需要上架/下架可在获得本次授权及 published 字段权限后 PATCH；不会由上传自动切换。

## 常用流程

1. AI 先读 schema 与 capabilities，再依据用户实际指示操作。
2. 创建时提供必要信息，默认保持草稿；现有项目先 GET，PATCH 仅提交获准变化。
3. 单个产物可以调用 web/downloads；多个产物一起发布时使用根目录含 release.json 的 ZIP，示例见 skill。发布描述只能使用 ZIP 内相对路径，不允许服务器绝对路径；文件名必须保留 path 的末段原名。
4. 整包先 `?dryRun=true` 校验，再正式提交。dryRun 仍会使用临时磁盘空间但不更改 catalog 或项目版本。正式提交前在发布写锁内验证读取时的 catalog revision，避免旧快照覆盖并发更新；返回 409 时重新读取再检查。
5. 正式发布复用原子发布事务：文件准备完成后才切换 catalog。未提供的旧内容保留。上传新下载只更新对应下载项，不会自动改标题、简介、displayVersion；整包需要改 displayVersion 时需额外 metadata 与字段权限。
6. 读取状态、历史、哈希，必要时下载比对。已授权上架后检查公共地址和真实浏览器表现；草稿的公共地址返回 404 是预期行为。

## 失败与重试

错误体：`{"error":{"code":"...","message":"..."}}`。

- 401：令牌不存在/错误/过期/撤销；403：跨源请求或项目/操作/字段越权。
- 400：请求、字段、ZIP、必填头或 SHA-256 不合法；413：上传大小超限。
- 404：项目或接口不存在；409：发布冲突或写锁繁忙。
- 500、超时或断网：结果可能未知，先读回状态/历史/哈希，不能盲目重试写操作。当前不提供跨请求 exactly-once 保证；相同整包依靠现有内容指纹在信息未变时返回 unchanged，截图追加则可能重复。

旧直接上传接口请求体先进入内存；新版客户端与后台试玩/下载采用下述分片接口。图片与单文件/ZIP总限额见schema。公网代理可能有更小的请求体上限或超时；大包必须在实际部署链路另行验收。本次开发没有变更 Cloudflare/DNS 或现有服务配置。

## 验证

`npm run verify` 包括构建、原有集成检查与 `selftest:publisher`。后者在隔离临时目录运行真实 HTTP 上传、草稿创建、字段权限、文件字节/哈希、整包 dryRun/原子提交、路径越界拒绝、令牌撤销/过期和 CLI/客户端检查。不会修改任何展示项目或生产数据。


## Admin 令牌管理（2026-11-05）

后台新增「令牌管理」页，登录现有 admin 即可生成、复制、删除、重命名、编辑项目范围/操作权限/字段权限/到期时间，并查看最近500条管理和发布API操作日志。

策略新增 `allProjects: true`，此时 projects 可为空，且自动授权未来项目；false或省略则继续按明确slug列表授权。修改范围即时生效，无须重新生成令牌。删除立即使令牌失效。

为支持重复复制，新签发令牌同时保存在权限受限的服务端令牌登记文件中，普通列表和capabilities不返回原文，仅登录管理员的复制接口返回。历史只存哈希的令牌不能恢复原文，可编辑权限或重新签发。

日志包含时间、令牌ID、操作/路径和HTTP状态，不记请求体及Authorization。旧操作不补录。管理接口为GET/POST /api/admin/tokens、PATCH/DELETE /api/admin/tokens/:id、POST /api/admin/tokens/:id/copy、GET /api/admin/tokens/logs。


## 分片上传（2026-11-05）

schema新增chunkUploads。两种入口使用同一磁盘任务实现：Bearer客户端 `/api/publisher/v1/uploads`，后台登录 `/api/admin/uploads`（沿用后台Cookie与x-fennec-admin）。

- POST /uploads：JSON必填slug、kind（web/download/release）、fileName、size、sha256；download还需platform/version；可选isDefault、entry、crossOriginIsolation、dryRun。返回id、chunkBytes=2097152、chunks、state。同一凭据与相同参数恢复同一任务。
- GET /uploads/:id：查询收到的分片、进度状态与发布result。
- PUT /uploads/:id/chunks/:index：从0计数，二进制请求体、X-Content-SHA256为本片哈希；最后一片按实际长度。重传同一片可覆盖，写入通过临时文件原子替换。
- POST /uploads/:id/complete：检查分片完整后立即返回202，由服务器异步流式合并校验、调用原发布事务。轮询GET取最终result。重复完成只返回原任务，不重复执行发布。
- DELETE /uploads/:id：取消并清理；活动发布不能取消。服务重启中断的发布显示interrupted，须先核对真实项目历史再人工决定取消重传，不能保证跨服务崩溃的exactly-once。

文件支持7天空闲保留和按需清理；publishing任务不自动清理。完成即清理大文件、保留回执。传输与合并不加载整个文件到内存；文件式入口直接复制到发布暂存，原始字节及文件名保留。原小文件直传接口继续保留。

Node客户端直接重跑原web/download/release命令续传，并提供upload-status/upload-cancel。后台重新选择相同文件和参数可续传，显示计算哈希/分片进度/发布状态。当前版本浏览器未提供单独任务管理页。


## 自动更新与反馈

新增updates、feedback权限；管理路径为 `/api/publisher/v1/services`，匿名反馈 `/api/feedback`，清单 `/api/updates/:slug/:platform/:channel/latest.json`。上传客户端支持update和update-status命令，chunkUploads新增update类型。普通下载发布和应用更新发布是独立动作。完整协议与客户端例子见 [应用更新与反馈](UPDATES_AND_FEEDBACK.md)。
