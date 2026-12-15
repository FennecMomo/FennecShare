# 后台功能与管理接口

`/admin` 使用本站管理员登录。登录后提供以下工作区，界面按本站项目卡片和双栏编辑布局组织。

| 工作区 | 作用 |
| --- | --- |
| 项目 | 创建记录、修改资料、上架/下架、发布试玩、下载文件、封面与截图 |
| 标签 | 新增/删除标签；删除时从相关项目摘除 |
| 数据 | 试玩点击、分享点击、下载计数及时间趋势/平台/项目统计 |
| 版本更新 | 按项目/平台/渠道发放应用更新，显示补丁收益、状态和清单地址 |
| 用户反馈 | 筛选、搜索、分页、读附件、回复和状态处理 |
| 令牌管理 | 生成/复制/删除/重命名、项目范围、操作/字段权限、有效期和日志 |

管理写接口沿用会话Cookie与 `X-Fennec-Admin: 1`，JSON正文用application/json。AI在其他环境优先使用Bearer发布接口，不把浏览器Cookie或后台密码分发给客户端。

## 基本后台接口

路径相对于 `/api/admin`，需要管理员登录（session/login为登录入口）。

| 接口 | 用途 |
| --- | --- |
| GET /session；POST /login、/logout、/password | 登录状态、登录、注销、修改密码 |
| GET/POST /projects | 列出全部项目或创建 |
| PATCH /projects/:slug | 编辑元信息 |
| PUT/DELETE /projects/:slug/web | 发布/移除试玩 |
| POST /projects/:slug/downloads；DELETE /projects/:slug/downloads/:fileName | 发布/移除下载 |
| PUT/DELETE /projects/:slug/cover | 替换/移除封面 |
| POST /projects/:slug/screenshots；DELETE /projects/:slug/screenshots/:index | 添加/删除截图 |
| GET/POST /tags；DELETE /tags/:label | 标签管理 |
| GET /stats?days=14 | 统计看板 |
| GET/POST /tokens；PATCH/DELETE /tokens/:id | 列表、生成、编辑、删除令牌 |
| POST /tokens/:id/copy；GET /tokens/logs | 管理员复制令牌、最近操作记录 |

试玩和下载后台已复用 [分片机制](/help/uploads)。这些后台管理操作不会因AI访问本说明而得到授权。

## 更新与反馈的统一管理接口

管理员路径前缀 `/api/admin/services`；Bearer管理工具使用 `/api/publisher/v1/services`，分别需updates或feedback权限，且受项目范围限制。

| 方法与相对路径 | 参数或用途 |
| --- | --- |
| GET /projects/:slug/services | 配置和发布记录/准备状态 |
| PATCH /projects/:slug/services | 同时提交acceptsFeedback布尔值和maxPatchRatio数值（大于0且不大于1）；先GET取得现值 |
| POST /projects/:slug/updates | 从downloadId发放更新，可附channel/notes |
| PATCH /projects/:slug/updates/:id | hidden布尔值，隐藏/恢复记录 |
| GET /feedback | slug/status/category/query/page筛选，每页20条 |
| GET /feedback/:id | 详情与附件信息 |
| PATCH /feedback/:id | status、reply、rejectionReason |
| GET /feedback/:id/attachments/:attachmentId | 管理者下载私有附件 |

已有发布包、旧版本、统计和反馈中可能包含用户数据；操作时保持用户授权范围。站点更新或重启导致后台会话失效时重新登录，不把会话过期当作数据丢失。
