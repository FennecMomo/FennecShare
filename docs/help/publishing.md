# 创建、编辑与发布项目

以下路径相对于 `/api/publisher/v1`，除帮助和schema等公开文档外，都需要发布令牌。先读 [权限](/help/auth) 和 [接口契约](/help/schema.json)。

## 创建项目：必要信息

```http
POST /api/publisher/v1/projects
Content-Type: application/json
Authorization: Bearer <token>
```

```json
{"slug":"my-app","title":"用户确认的名称","summary":"用户确认的一句话说明","categories":["desktop"]}
```

四项必填：slug、title、summary、categories。类型为 web/desktop/mobile，可多选。slug 使用小写字母、数字和单连字符，创建后不可变。title最长120字、summary最长400字。其他可选字段及类型以schema为准。

省略 published 默认创建草稿；只有获准公开发布时才提交 `published:true`。封面、截图、下载和试玩不是创建草稿的必填项。缺少必要文案时先向用户索取，不编造介绍。

## 编辑项目

`PATCH /projects/:slug` 只携带实际获准的变化，例如 `{"summary":"新简介"}`。未提供的字段保留，不能用一份空表单或默认值覆盖已有信息。令牌的scope和editableFields都必须允许。

读取 `GET /projects/:slug` / `GET /projects` 可看到获准项目，包括草稿；`GET /projects/:slug/releases` 读取发布历史。

## 发布内容

优先用 [分片上传](/help/uploads) 或 [上传客户端](/help/clients)。小文件仍可使用旧直接接口：

| 方法与相对路径 | 文件或字段 |
| --- | --- |
| PUT `/projects/:slug/web` | 原HTML/ZIP；X-File-Name、X-Content-SHA256；可选?entry指定原入口 |
| PUT `/projects/:slug/downloads` | 原下载文件；X-File-Name、X-Platform、X-Version、X-Content-SHA256；可选X-Default:true/false |
| PUT `/projects/:slug/cover` | 原PNG/JPEG/WebP；X-Alt、X-Content-SHA256 |
| POST `/projects/:slug/screenshots` | 原截图；X-Alt、X-Content-SHA256 |
| POST `/projects/:slug/releases` | 根目录带release.json的ZIP；X-Content-SHA256；可?dryRun=true |

文件名、版本、alt请求头用 `encodeURIComponent` 编码；SHA-256是原始请求体的64位小写十六进制。二进制直接作为body发送，不是JSON/base64文件。

普通下载同名时替换当前下载记录，历史文件保留；若用户需要不同版本同时列出，使用其提供的带版本原文件名。上传普通下载不会自动改标题、displayVersion、上架状态或自动更新清单。

## ZIP原子整包发布

用web和downloads目录装原产物，在ZIP根目录放传输描述release.json：

```json
{
  "displayVersion":"1.2.0",
  "web":{"directory":"web","entry":"原入口.html","crossOriginIsolation":false},
  "downloads":[{"path":"downloads/MyApp-1.2.0.exe","fileName":"MyApp-1.2.0.exe","platform":"windows","version":"1.2.0","default":true}]
}
```

web/downloads至少一项；未提供的内容保留。描述里的路径只能指向ZIP内；下载fileName须等于path末段原名。displayVersion可省略，提交时需metadata和该字段权限。描述不接受夹带标题、简介或删除操作。

可以先dryRun校验再正式发布；dryRun会使用临时磁盘，但不提交catalog或项目版本。正式提交校验catalog修订，409需重新读取确认。文件准备完成后才切换目录记录。

## 内容与图片规则

文件字节和文件名保持原样，不改交付物代码和样式、不注入示例数据、不复制或重命名入口来适配托管。封面/截图必须是项目实际呈现的画面，alt如实说明状态，不先造几条假数据再截图。

发放客户端自动更新请另读 [应用更新](/help/updates)；它不是普通下载上传的隐含动作。
