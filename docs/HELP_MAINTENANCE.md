# AI 帮助文档维护

公开入口 `/help` 面向使用本站的 AI，默认返回 UTF-8 Markdown，不依赖浏览器执行 JavaScript。`/help/all` 汇总全部文档，`/help/index.json` 提供机器索引，`/help/schema.json` 与发布 API 的 schema 共用实现；`/llms.txt` 和响应的 Link 头帮助发现入口。

## 新增或修改页面

1. 只在 `docs/help/` 放置准备公开的说明，首行使用 `# 标题`，随后写简短摘要。不要放入实例凭据、私有反馈、内部地址或本地测试说明。仓库其他文档不会自动公开。
2. 文件名与目录使用小写字母、数字、连字符。例如 `docs/help/feedback.md` 对应 `/help/feedback`；`docs/help/guides/first-publish.md` 对应 `/help/guides/first-publish`；目录中的 `index.md` 对应目录本身。
3. 页面使用 `/help/...` 链接。在首页添加主题导航，并在 `changelog.md` 记录功能变化和兼容事项；构建自动收集页面，检查重名、保留地址、占位符与内部帮助链接。
4. 运行 `npm run build`，然后重启 API。仅更新文字时可运行 `npm run build:help` 后重启。服务在启动时读取文档快照，避免重新构建直接改变运行中的文档。

`all`、`index.json`、`schema.json` 是保留路由。文档页可附加 `.md`；首页别名为 `/help/index.md`。使用 `?format=json` 或 `Accept: application/json` 返回正文和元信息。HTTP GET/HEAD、ETag 与 no-cache 支持读取和重新验证。

## 与代码保持一致

以下占位符由服务在响应时替换，不手写当前实例的数字或权限列表：

- `{{runtimeLimits}}`：发布限制和媒体/分片大小；
- `{{scopes}}`：发布令牌 scope；
- `{{editableFields}}`：元信息字段；
- `{{enums}}`：项目类型、平台和上传类型。

API 和帮助共用 `server/publisher/schema.ts`。增加接口或能力时同时更新契约、相关主题说明及更新记录；帮助不自动从业务代码推导操作语义。

每次完整构建会将 package.json 版本、编译产物及帮助正文内容生成 SHA-256 buildId，另记 builtAt。软件版本、内容目录 revision、应用版本是三件不同的事。更新记录描述当前构建的功能，不是服务器部署日志；同版本号下用 buildId 核对构建。

## 本次验证边界

使用前后端构建、帮助链接校验与本地 HTTP 读取检查确认基本可用。生产域名、反向代理和缓存链路等需在实际部署后核验；待验证内容记录在 `docs/PENDING_TESTS.md`。
