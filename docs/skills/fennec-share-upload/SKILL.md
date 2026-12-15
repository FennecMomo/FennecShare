---
name: fennec-share-upload
description: 使用 Fennec Share 发布 API 创建项目、修改已授权的项目信息、发布下载版本和网页试玩、上传真实封面截图。适用于上传或维护展示项目；不用于修改分享站本体或擅自改写项目交付物。
---

# Fennec Share 上传

## 先确定允许做什么

用户针对哪个项目、哪些操作的明确指示是授权来源。令牌的权限只是技术上限，不是允许改写项目内容的授权。已有授权足够时直接执行，不重复确认。

- 只上传指定项目。原文件保持字节和文件名；不要把入口复制或改名为 index.html，不注入示例数据，不修复、美化交付物。需要打包时仅创建新的传输 ZIP，保持包内文件原样。
- “发布新版本”通常只授权更新版本产物和用户提供的版本号，不自动授权改标题、简介、封面、标签或排序。需要新文案但缺少信息时询问用户，不编造。
- 封面截图必须由项目真实运行画面取得；不得为了截图先填假数据。alt 如实说明实际状态。
- 创建必需 slug、title、summary、categories。slug 先确认再创建，之后不可改。其他字段可省略；省略 published 默认草稿。没有封面、截图、下载或试玩也可以先创建草稿。
- 不直接编辑生产数据目录；不借上传修改 DNS、Cloudflare、服务配置。上传 skill 不授权改变这些配置。
- 不读取或修改后台密码。不要把令牌写入仓库、输出、URL、截图或用户可见报告。

## 发现接口与权限

从用户或项目配置取得站点根 URL 和发布令牌文件；使用 HTTPS（仅本机回环测试可以 HTTP）。不要猜测凭据或站点地址。

1. `GET <base>/api/publisher/v1/schema`：无需认证，返回接口、必填字段、限制及类型，按当前返回值操作。
2. `GET .../capabilities`，带 `Authorization: Bearer <token>`：确认 projects、scopes、editableFields、expiresAt。操作、项目和提交的元信息字段都必须获准；创建时 title、summary、categories 等也受 editableFields 限制。
3. 有 read 权限时读取 `/projects/:slug`，取得现有值和 revision，只修改本次任务需要的字段。其他字段省略，不发送猜测值、空字符串或默认值去覆盖。

可使用随附的 Node 22+ [客户端](scripts/upload.mjs)。凭据由环境变量 `FENNEC_TOKEN_FILE` 指向的文件读取，站点由 `FENNEC_BASE_URL` 提供。客户端对web/download/release自动使用2 MiB分片；失败分片最多尝试3次，发布操作通过任务回执查询，不盲目重试。也可以使用其他能保持原始字节和请求头的 HTTP 客户端。

```powershell
$env:FENNEC_BASE_URL = 'https://用户指定的站点'
$env:FENNEC_TOKEN_FILE = 'C:\安全位置\publisher-token.txt'
node <skill目录>/scripts/upload.mjs schema
node <skill目录>/scripts/upload.mjs capabilities
node <skill目录>/scripts/upload.mjs get --slug my-tool
```

Linux/macOS 使用同名环境变量，脚本与 API 相同。

## 操作

所有路径相对于 `/api/publisher/v1`；除 schema、skill、client.mjs 外都需 Bearer 令牌。不要使用后台 Cookie 登录代替令牌。

### 创建与编辑

- `POST /projects` JSON：必填 slug、title、summary、categories；categories 是 web/desktop/mobile 中一项或多项。
- 可选：description、tags、displayVersion（字符串或 null）、sortOrder、demo、published。默认草稿，确认本次允许公开发布后再明确提交 published:true。
- `PATCH /projects/:slug` JSON：仅提交实际获准改动的字段。slug、id、web、downloads、createdAt、releaseHistory 等不能通过元信息接口修改。未知字段、错误类型会报错，不应静默丢弃。

```text
node <skill目录>/scripts/upload.mjs create --json create.json
node <skill目录>/scripts/upload.mjs patch --slug my-tool --json patch.json
```

### 上传试玩

`PUT /projects/:slug/web`，请求体为原始 HTML 或 ZIP，必须提供：

- X-File-Name：原始文件名，encodeURIComponent 编码。
- X-Content-SHA256：原始请求体 SHA-256，64 位小写十六进制。
- Content-Type：text/html 或 application/zip。

ZIP 非标准入口通过 `?entry=<原入口的相对路径>` 指定，或者用版本整包显式指定。不要改名来迎合自动入口识别。
可选 X-Cross-Origin-Isolation:true|false；仅当构建需要 SharedArrayBuffer / 多线程时启用。Gzip/Brotli 自动响应，.unityweb 保留客户端解压逻辑；启用隔离需要 HTTPS、外部资源有相容 CORS/CORP。

```text
node <skill目录>/scripts/upload.mjs web --slug my-tool --file 游戏试玩.zip --entry 游戏.html --isolation true
```

### 发布下载版本

`PUT /projects/:slug/downloads`，原始二进制请求体，必填 X-File-Name、X-Platform、X-Version、X-Content-SHA256。平台是 windows/android/html/linux/macos/other。X-Version 按 encodeURIComponent 编码。X-Default:true|false 可选。

同名文件替换当前下载记录，原历史版本仍保留。保留旧版本下载入口时，用用户提供的带版本原文件名发布。上传下载包不会自动修改 displayVersion 或上架状态；这两项需要额外获准后 PATCH。

```text
node <skill目录>/scripts/upload.mjs download --slug my-tool --file MyTool-1.2.exe --platform windows --version 1.2 --default true
```

### 原子发布多个产物

`POST /projects/:slug/releases`：上传 ZIP，请求头 X-Content-SHA256。需要 releases 权限及每种内容相应的 web/downloads 权限。ZIP 根目录放发布描述 release.json，内容示例：

```json
{
  "displayVersion": "1.2",
  "web": { "directory": "web", "entry": "游戏.html", "crossOriginIsolation": false },
  "downloads": [
    { "path": "downloads/MyTool-1.2.exe", "fileName": "MyTool-1.2.exe", "platform": "windows", "version": "1.2", "default": true }
  ]
}
```

路径只能指向 ZIP 内文件；fileName 必须等于 path 末段，保留原名。web/downloads 至少一项；未提供的内容保留。displayVersion 可省略，提交时额外需要 metadata 权限及 displayVersion 字段权限。不支持在描述里夹带标题、简介或删除操作。该描述是传输元数据，放在项目产物目录外，例如 web/ 与 downloads/ 的同级。

先 `?dryRun=true` 做校验，再正式发布。dryRun 不提交 catalog 或项目版本，但会写入和清理临时暂存文件。正式发布采用既有写锁及原子 catalog 切换；若返回 revision_conflict，重新读取当前项目并检查授权后再决定是否提交。

```text
node <skill目录>/scripts/upload.mjs release --slug my-tool --file release.zip --dry-run true
node <skill目录>/scripts/upload.mjs release --slug my-tool --file release.zip
```

### 封面与截图

`PUT /projects/:slug/cover` 替换封面；`POST /projects/:slug/screenshots` 追加截图。原始 PNG/JPEG/WebP 请求体，X-Alt（encodeURIComponent 编码）如实描述截图状态，X-Content-SHA256 必填。上限以 schema 返回值为准。只在用户明确授权项目画面变动时调用。

```text
node <skill目录>/scripts/upload.mjs screenshot --slug my-tool --file screenshot.png --alt "首次打开，列表为空"
```

## 验收与停止条件

- 读取项目和 `/projects/:slug/releases` 检查 releaseId、版本、入口、hash、上架状态和原有信息是否保留。比对本地 SHA-256 与下载记录；必要时 GET 下载再比对文件字节。
- 草稿状态的公共试玩/下载 404 是预期行为，不擅自上架来验证。正式公开后检查入口和资源，真实浏览器运行验收与 HTTP 成功分别报告。
- 401：停止并请求有效令牌；403：停止越权操作，报告缺少的项目/操作/字段权限，不改用后台或 SSH 绕过。
- 400/413：修正请求或说明限制，不修改交付物凑合上传。409：读回状态后决定下一步。
- 请求超时、连接断开或 500：结果可能未知，先读回项目/历史并比对哈希，不能盲目重试写操作（截图追加尤其会重复）。API 不承诺 exactly-once。
- 最终报告项目地址、操作、releaseId、已验证的内容和未验证项；不把“上传成功”称为实际运行验收通过，也不把本地测试称为生产部署成功。

全项目令牌使用 `allProjects: true`，不受 projects 清单限制，包含未来项目；仍需遵守用户本次授权和 scopes、editableFields。管理员可在 admin 令牌管理页调整范围、权限和到期时间。


## 大包分片与续传

当前客户端的 web、download、release 命令默认使用网站分片 API，不需要联系 Hermes，也不把整个文件读入内存。先GET schema确认chunkUploads能力；若目标站点尚未提供此能力，停止并告知需要部署更新，不把大包改成单请求强行重试。

单片2 MiB，每片和合并后的完整文件均校验SHA-256。客户端输出任务ID和进度。断网或关闭进程后，使用同一站点、同一令牌、同一文件、相同发布参数再次执行原命令，可找回相同任务，跳过已上传分片。更换令牌或任何参数会得到不同任务，不等于续传。不要重命名或改文件内容。

```text
node <skill目录>/scripts/upload.mjs upload-status --id <任务ID>
node <skill目录>/scripts/upload.mjs upload-cancel --id <任务ID>
```

任务状态：uploading可以继续传；publishing只等待并查询；completed读取result即原发布结果，重复完成不会再次发布；failed/interrupted先检查项目与发布历史，确认是否已生效，再决定取消旧任务后重传。服务重启会保留已传分片；若恰好在发布事务期间重启，任务显示interrupted，不自动再次发布。取消活动发布会被拒绝。

上传任务及分片落在服务器uploads暂存目录。空闲超过7天的非publishing任务会在后续创建任务时按需清理；完成立即释放分片和合并文件，保留回执。旧任务过期清理后无法恢复。dryRun与正式release参数不同，因此各有上传任务。

此方案减少单请求大小和传输内存，但仍受服务器磁盘、总发布体积上限和公网连接可用性影响；不要声称已验证所有网络条件或任何大小的文件。


## 自动更新版本与反馈管理

普通download上传不会自动切换应用更新源。用户明确要求发放应用更新时，使用新增 `updates` 权限；元信息和原下载清单保持不变：

```text
node <skill目录>/scripts/upload.mjs update --slug my-app --file MyApp-1.2.0.exe --platform windows --version 1.2.0 --channel stable --notes-file notes.txt
node <skill目录>/scripts/upload.mjs update-status --slug my-app
```

update使用分片续传；上传任务完成后结果可能仍处于building，要继续查询update-status，只有ready才表示更新清单已切换。反馈和更新管理API使用 `/api/publisher/v1/services` 前缀，具体路径以schema及站点文档为准。旧令牌不会自动获得updates或feedback权限，缺少权限时报告，不绕过后台。

每个平台/渠道的清单为 `/api/updates/<slug>/<platform>/<channel>/latest.json`。保留完整包，自动尝试对最近一个ready版本生成FAD1补丁；默认补丁小于整包60%且重建校验通过才发布。无合适旧版本、补丁不划算或生成失败时分发完整包。相同版本不可换成其他字节；失败/中断构建应查记录后使用新的版本号发布，不删数据强行覆盖。

匿名软件反馈入口是 `/api/feedback`，每条使用自己的X-Feedback-Token与submissionId，首次请求前必须持久保存，用原metadata重试。管理反馈用feedback权限：GET `/services/feedback`、GET/PATCH `/services/feedback/:id`；PATCH提交status、reply、rejectionReason。处理反馈和向用户承诺修复须有用户本次明确指示，不因技术权限自动批量关闭/拒绝。

面向应用的Node22+参考SDK可从 `/api/integration/client.mjs` 下载，提供prepareUpdate（校验与整包回退）、loadOrCreateFeedbackTicket/submitFeedback/getFeedback/closeFeedback。发布令牌只给管理工具，不能嵌入发行应用。SDK不替换正在运行的应用，不代表已有EXE/APK自动完成接入；安装、签名和设备验收由具体应用负责。
