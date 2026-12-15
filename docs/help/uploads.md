# 大文件、分片与续传

Node上传客户端的web/download/release/update命令默认使用分片。先检查 [API契约](/help/schema.json) 中chunkUploads能力，不要向旧实例强行发送大请求。

发布API前缀为 `/api/publisher/v1/uploads`，使用Bearer令牌；后台使用 `/api/admin/uploads`，沿用admin会话和管理请求头。每片2 MiB，索引从0开始。所有上传字节原样落盘，合并后校验整个文件SHA-256，再调用发布事务。

## 任务接口

| 方法与相对路径 | 输入与行为 |
| --- | --- |
| POST `/uploads` | JSON描述，返回id、state、chunkBytes、已收chunks |
| GET `/uploads/:id` | 查询进度、状态和最终result |
| PUT `/uploads/:id/chunks/:index` | 原始分片；X-Content-SHA256是该片哈希 |
| POST `/uploads/:id/complete` | 检查分片齐全后返回202，异步合并校验和发布 |
| DELETE `/uploads/:id` | 取消和清理非活动发布任务 |

创建示例：

```json
{"slug":"my-app","kind":"download","fileName":"MyApp-1.2.0.exe","size":123456789,"sha256":"原文件SHA256","platform":"windows","version":"1.2.0"}
```

必填slug/kind/fileName/size/sha256。kind为web、download、release、update：download需platform/version，可带isDefault布尔值；web可带entry/crossOriginIsolation；release可带dryRun；update需platform/version，还可带channel/notes，并需updates权限。channel默认stable，使用1–32位小写字母/数字/连字符；notes最长20000字。更多枚举与限制见schema。

同一凭据和相同描述会找回同一任务。重新执行相同客户端命令时跳过已收到分片。更换令牌、文件内容、文件名、版本、dryRun或其他参数会产生另一个任务，不能算原任务续传。

## 状态与重试

- uploading：可继续传缺片；单片长度须与目标片长度一致。
- publishing：只等待和查询，不删除或重新提交其他发布任务。
- completed：读取result；同一任务重复complete不会再次发布。
- failed：先查项目及历史再决定处理，不能直接当作未生效。
- interrupted：服务可能在发布期间重启；先核查真实结果，再决定取消并重传，不自动重复发布。

update类型的上传result可能仍是应用版本的building状态，需继续查服务发布记录直到ready。上传任务完成和更新清单已就绪是不同阶段。

客户端自动为失败分片最多尝试3次；完成请求结果未知时转为查询任务。上传完成会释放分片和合并文件，保留回执。空闲超过7天的非publishing旧任务在后续创建任务时按需清理，旧任务被清理后不能续传。

```text
node upload.mjs upload-status --id <任务ID>
node upload.mjs upload-cancel --id <任务ID>
```

原文件流式读取，服务端流式合并和复制，避免整个大包进入内存。分片减少单次请求大小，仍受总文件大小、磁盘空间、网络和代理超时约束。具体限制看 [当前实例限制](/help/limits)。
