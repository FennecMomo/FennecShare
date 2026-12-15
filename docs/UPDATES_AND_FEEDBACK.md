# 增量更新与反馈接入

## 参考与边界

参照用户提供的 [ManagerCore](https://github.com/FennecMomo/ManagerCore) 公开提交 `044697f` 的 [反馈协议](https://github.com/FennecMomo/ManagerCore/blob/044697f/docs/feedback-api.md) 和 [分发模块](https://github.com/FennecMomo/ManagerCore/blob/044697f/docs/distribution-api.md)。参考版0.2.0提供整包发布和反馈，没有现成通用增量清单。share使用自己的Node/磁盘存储和项目slug，不依赖ManagerCore的账号、SQLite或运行服务；接口不声称兼容其 .NET SDK。

保留ManagerCore的关键原则：单条反馈私有凭证、原提交ID幂等、附件私有、状态处理；更新使用不可变产物、大小与SHA-256、匹配旧版本/旧哈希才用补丁、失败回退完整包。界面采用本站现有卡片、标签、项目双栏编辑样式，没有复制参考站页面。

所有功能属于网站本体；开发及基本检查没有变动现有展示项目和生产数据。不会自动给已有 EXE/APK/Unity 项目注入更新或反馈代码，实际应用要按下面协议接入。

## 前端入口

- 前台项目详情：项目介绍 / 版本动态 / 反馈建议。版本动态列出平台、渠道、说明、整包和增量大小；反馈页可提交、附日志/截图、查看处理进度、导入/导出私有回执、关闭自己的反馈。
- admin：新增「版本更新」和「用户反馈」。版本更新按项目发布文件或选用已有下载文件，展示构建状态、补丁收益、清单地址和隐藏/恢复操作；可暂停项目收集反馈、设置补丁比例。反馈工作区按项目/状态/分类/关键词筛选和分页，右侧查看正文、下载附件、接受/拒绝/完成并回复。
- 新令牌权限：`updates`、`feedback`。旧令牌不会自动取得新权限；管理员在令牌页手动授权。匿名反馈客户端不需要发布令牌，禁止向发行的软件嵌入发布令牌或admin密码。

## 发布版本

后台选择项目、平台、版本号、渠道（默认 stable）、更新说明和原始安装包。上传复用2 MiB分片续传。若选择现有下载条目，则以该条目的平台和版本发布，不改原文件或下载记录。

命令行发布：

```text
node <skill目录>/scripts/upload.mjs update --slug my-app --file MyApp-1.2.0.exe --platform windows --version 1.2.0 --channel stable --notes-file notes.txt
```

原有文件名与字节不变。单独发布更新版本不会修改标题、简介、封面、展示版本号、上架状态或原下载列表。发布普通下载包不会自动将它作为更新版本；这是后台明确执行的另一个动作。

服务器CLI（生产数据操作通过该CLI或API引擎，不手工改JSON）：

```text
DATA_DIR=<数据目录> node dist/tools/services.js publish-update --slug my-app --file /path/MyApp-1.2.0.exe --platform windows --version 1.2.0 --channel stable
```

同项目/平台/渠道/版本不覆盖；相同文件重复请求返回原记录，若内容不同则409。文件复制并校验后后台异步生成补丁，只有ready版本才进入公开清单；之前的ready版本在此期间继续分发。生成失败或补丁比例过大时，完整包有效便正常发布full-only版本。首次发布仅整包。`building`进程因服务器重启中断时显示interrupted，不自动重发；检查记录后使用新的版本号发布（未提供重试同版本构建按钮）。

默认只针对同平台/渠道最近的一个已就绪版本生成补丁；跨多版或哈希不符的客户端直接整包。默认补丁必须小于整包60%，后台可设置0–1比例，影响后续版本。算法为 `fad1`：gzip封装原文件区间复制/新字节指令，与FurtherAgent FAD1基础指令格式一致。生成器使用64 KiB固定块复用，所有文件类型都可尝试；插入偏移、压缩安装包等可能复用率低，不保证每版都能有效缩小。发布前实际重建并校验整个目标文件，绝不修改原安装包。

## 更新公开API

```text
GET /api/projects/:slug/services
GET /api/updates/:slug/:platform/:channel/latest.json
GET /api/updates/:slug/releases/:id/full
GET /api/updates/:slug/releases/:id/delta
GET /api/integration/client.mjs
```

项目需已上架；不存在的清单或补丁404。清单不缓存，产物不可变并支持HEAD/HTTP Range。隐藏版本会从清单和前台记录隐藏，已有产物链接保留；若整个项目下架，更新入口停止提供。网页不会检测本机安装版本或直接启动安装器。

```json
{
  "schemaVersion": 1,
  "project": "my-app",
  "platform": "windows",
  "channel": "stable",
  "version": "1.2.0",
  "notes": "本次更新说明",
  "publishedAt": "ISO-8601 UTC",
  "full": {"fileName":"MyApp-1.2.0.exe","size":123456,"sha256":"64位小写十六进制","url":"/api/updates/.../full"},
  "deltas": [{"algorithm":"fad1","fromVersion":"1.1.0","baseSha256":"旧文件哈希","fileName":"1.1.0-to-1.2.0.fad","size":23456,"sha256":"补丁哈希","url":"/api/updates/.../delta"}]
}
```

## 应用客户端接入（Node 22+参考SDK）

构建时生成独立ES模块 `dist/integration/client.mjs`，经上述同名端点提供下载。API可由任何语言实现；附带SDK只面向Node，不代表已有C#/Unity/Android应用自动完成接入。

```js
import {prepareUpdate} from './client.mjs';
const result = await prepareUpdate({
  manifestUrl:'https://share.example.com/api/updates/my-app/windows/stable/latest.json',
  project:'my-app', platform:'windows', channel:'stable',
  currentVersion:'1.1.0', baseFile:'./MyApp-1.1.0.exe',
  output:'./incoming/MyApp-1.2.0.exe'
});
// result: {version,mode:'delta'|'full'|'cached',file}
```

SDK匹配project/platform/channel与旧版本和哈希，验证补丁/整包大小和哈希，重建成新文件；差分失败回退整包，取消不触发回退。下载使用以目标哈希命名的partial文件并请求Range续传。SDK只交付校验后的文件，不替换正在运行的应用；关闭程序、备份、安装、回滚和重启由宿主/安装器处理。

## 反馈公开API

```text
POST /api/feedback
GET /api/feedback/:id
POST /api/feedback/:id/close
POST /api/feedback/:id/attachments
```

每条反馈使用独立 `X-Feedback-Token`（32随机字节Base64URL，无填充）。先持久化token、submissionId与原metadata再请求；后续重试必须使用原始内容。服务器只保存反馈凭据哈希（与支持管理员复制的发布令牌机制不同）。

提交JSON必填slug、submissionId（UUID）、category、title（1–120字）、body（1–10000字）；可选reporterName（80）、appVersion（40）、osDescription（200）。category为Problem/Suggestion/Experience/Other。首次201，原内容与原凭据重试200且返回同一id；内容变化409。无发布者登录要求，查询和关闭都用原凭据。

返回FeedbackView：id、slug、submissionId、标题/正文/环境、status、reply、rejectionReason、时间和附件列表，不含凭据哈希。状态为PendingReview、Accepted、Rejected、Completed、UserClosed；拒绝需原因，已完成和用户关闭不再转回其他状态。

附件分开发送原始二进制：`POST /api/feedback/:id/attachments`，X-File-Name为encodeURIComponent编码的原名，并带原回执凭据；单个25 MiB，最多10个、总50 MiB，接受常见图片/文档/压缩包/日志。同名同哈希重试返回原附件。附件只由已登录管理员或具备该项目feedback权限的管理者下载，不公开挂到项目页面。提交者关闭或反馈结束后不再添加附件。

Node参考：

```js
import {loadOrCreateFeedbackTicket,submitFeedback,getFeedback,closeFeedback} from './client.mjs';
const base='https://share.example.com';
const ticket=await loadOrCreateFeedbackTicket('./private/feedback-ticket.json',{
  slug:'my-app',category:'Problem',title:'无法打开文件',body:'复现步骤…',appVersion:'1.2.0'
}); // 在第一次请求之前持久保存回执凭据，不要公开此文件。
const result=await submitFeedback(base,ticket,['./app.log']);
const receipt=await getFeedback(base,result.id,ticket);
// await closeFeedback(base,result.id,ticket);
```

网页把回执存于当前浏览器，并提供导入/导出；清除浏览器数据会丢失未导出的查询凭据。附件未确认时重试要重新选择原附件；新反馈不会挤掉旧回执。关闭新反馈收集不会影响既有回执查询和原内容重试。

## 管理API

路径前缀为 `/api/admin/services`（现有登录Cookie和管理请求头）或 `/api/publisher/v1/services`（Bearer令牌及项目范围）。

| 方法与路径 | 说明 |
| --- | --- |
| GET /projects/:slug/services | 项目服务设置、版本及构建状态 |
| PATCH /projects/:slug/services | `{acceptsFeedback,maxPatchRatio}` |
| POST /projects/:slug/updates | 从已有downloadId发布，附可选channel/notes |
| PATCH /projects/:slug/updates/:id | `{hidden:boolean}` 隐藏或恢复 |
| GET /feedback | slug/status/category/query/page筛选，每页20条 |
| GET /feedback/:id | 反馈详情 |
| PATCH /feedback/:id | `{status,reply,rejectionReason}` |
| GET /feedback/:id/attachments/:attachmentId | 管理者下载私有附件 |

管理员复用当前后台会话，不新增独立登录或密码体系。更新接口使用updates权限，反馈管理使用feedback权限；匿名反馈不接受发布令牌作为所有反馈的万能查询凭证。

## 数据、备份与验证

新增 `DATA_DIR/services/<slug>/` 保存设置/不可变完整包/补丁/版本索引，`DATA_DIR/feedback/<id>/` 保存反馈和私有附件。已有catalog/项目数据结构不迁移。既有发布CLI备份已覆盖这两个目录，反馈中包含私有内容，备份须当作私有数据保管。凭据目录仍不随普通内容备份回滚。

本次只做构建和临时目录中的关键HTTP/客户端流程检查，详情见 `docs/PENDING_TESTS.md`。未进行全面回归、效果测试或安全专项；未部署服务器、未接入真实发行应用。
