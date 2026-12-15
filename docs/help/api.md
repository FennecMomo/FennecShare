# 浏览、分享与公开 API

无需管理令牌即可浏览已上架项目。草稿和下架项目不出现在公开目录；相应试玩、下载和更新入口会停止提供。

| 方法与地址 | 返回或用途 |
| --- | --- |
| GET `/healthz` | 健康状态、catalog revision、项目总数与上架数 |
| GET `/api/projects` | 已上架项目、标签和计数，不含磁盘存储路径 |
| GET `/api/projects/:slug` | 单个已上架项目 |
| GET `/api/projects/:slug/services` | 反馈收集开关、已发布更新版本 |
| GET `/play/:slug/` | 稳定试玩入口，跳转到不可变版本目录 |
| GET `/download/:slug/:fileName` | 登记的文件下载，支持 HEAD 和 Range |
| GET `/download/:slug` | 跳到唯一或默认文件；多文件无默认时409 |
| GET `/media/:slug/r/:releaseId/:file` | 登记过的封面/截图 |
| GET `/api/updates/:slug/:platform/:channel/latest.json` | 应用更新清单 |
| GET `/api/integration/client.mjs` | 应用端 Node 参考 SDK |
| GET `/api/publisher/v1/schema` | 发布契约、枚举、运行配置中的限制，无需令牌 |
| GET `/api/publisher/v1/skill` | 可分发的上传 SKILL.md |
| GET `/api/publisher/v1/client.mjs` | AI 上传 Node 客户端 |

分享链接为 `/?p=<slug>`，打开时显示对应项目详情。前台支持网页/桌面/手机类型及标签筛选。项目详情中的“版本动态”是自动更新版本记录，与普通下载列表不同。

目录中的 `revision` 是内容目录修订号，不是软件版本，也不是应用安装包版本。软件构建标识见 [帮助索引](/help/index.json)，应用版本看更新清单中的 version。

试玩页面在独立标签运行，同源内容只应发布可信项目。本站不为项目生成业务后端、用户数据库或远端运行桌面程序。

下一步：[创建或更新项目](/help/publishing) · [更新协议](/help/updates) · [反馈协议](/help/feedback)。
