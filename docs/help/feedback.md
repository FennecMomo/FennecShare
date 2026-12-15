# 反馈接入与处理

匿名应用用户无需发布者账号。每条反馈使用独立的X-Feedback-Token和submissionId，不向应用内嵌网站发布令牌或管理员密码。

## 提交与重试

1. 先生成并持久保存UUID submissionId和32随机字节的Base64URL令牌（无填充，43字符）。
2. 使用 `POST /api/feedback`，请求头X-Feedback-Token，JSON正文包含原metadata。
3. 网络失败重试使用相同ID、令牌和内容。不能每次生成新ID，否则可能重复。

```json
{"slug":"my-app","submissionId":"UUID","category":"Problem","title":"无法打开文件","body":"复现步骤与实际结果","reporterName":"可选称呼","appVersion":"1.2.0","osDescription":"Windows"}
```

必填slug、submissionId、category、title、body；category为Problem/Suggestion/Experience/Other。标题1–120字、正文1–10000字；可选称呼80字、版本40字、系统描述200字。项目须公开且允许新反馈。

第一次201，原请求重试200且返回同一反馈ID；同ID不同内容409。服务器只存该反馈凭据的哈希。

## 查询、关闭和附件

- `GET /api/feedback/:id`：用原X-Feedback-Token读正文、状态、回复和附件信息。
- `POST /api/feedback/:id/close`：用原凭据由提交者关闭。
- `POST /api/feedback/:id/attachments`：原二进制body，原凭据及encodeURIComponent编码的X-File-Name。

附件最多10个、单个25 MiB、合计50 MiB；常见图片、文档、压缩包和日志。同名同哈希重试返回原附件。结束的反馈不能追加附件；附件不公开到项目页面，管理者通过管理接口下载。

状态为PendingReview（待审核）、Accepted（已接受）、Rejected（已拒绝）、Completed（已完成）、UserClosed（用户已关闭）。拒绝需原因；完成/用户关闭的条目不能再转回其他状态。管理者可回复，提交者凭回执查询。

网页会在本浏览器保存回执，并提供导出/导入；清除浏览器数据会丢失未导出的凭据。导出的文件包含私有凭据，不能公开分享。暂停新反馈后，已有回执和原请求重试仍可用。

## SDK示例

```js
import { loadOrCreateFeedbackTicket, submitFeedback, getFeedback } from './client.mjs';
const ticket = await loadOrCreateFeedbackTicket('./private/ticket.json', {
  slug:'my-app', category:'Problem', title:'无法打开文件', body:'复现步骤…', appVersion:'1.2.0'
});
const receipt = await submitFeedback('https://share.example.com', ticket, ['./app.log']);
const current = await getFeedback('https://share.example.com', receipt.id, ticket);
```

管理反馈使用admin登录或项目范围内的feedback权限。不能因为具备权限，就擅自批量拒绝、关闭或承诺修复。接入工具见 [客户端](/help/clients)。
