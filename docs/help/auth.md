# 认证与权限

后台管理员使用 `/admin` 的现有登录；AI 发布客户端使用 `Authorization: Bearer <token>`；匿名反馈提交者使用单条反馈自己的 `X-Feedback-Token`。三者用途不同。

## 发布令牌

维护者在 admin「令牌管理」生成令牌，配置：

- `projects`：明确的项目 slug 列表；
- `allProjects: true`：不受 projects 列表限制，包含现在和未来的项目；
- `scopes`：允许的操作；
- `editableFields`：可提交的元信息字段；
- `expiresAt`：有效期，查询 capabilities 获取实际值，不假定所有令牌都是30天。

管理页支持重命名、改范围/权限/到期时间、复制、删除和操作日志。删除立即使令牌失效。旧令牌如果仅保存哈希则不能恢复原文，需要生成新令牌；新令牌支持管理员再次复制，普通列表和 capabilities 不返回密钥。

```http
GET /api/publisher/v1/capabilities
Authorization: Bearer <用户提供的令牌>
```

### 当前操作权限

{{scopes}}

`read` 可读取获准项目和历史；`create` 创建项目；`metadata` 修改项目资料；`web` 发布试玩；`downloads` 上传下载文件；`media` 上传封面截图；`releases` 发布 ZIP 整包，同时还需所含内容的权限；`updates` 管理自动更新；`feedback` 读取和处理反馈。

### 当前元信息字段

{{editableFields}}

创建时也检查提交字段的权限，例如 title、summary、categories。普通 PATCH 只提交本次需要变动的字段；slug、id、内部路径、发布时间和内容记录不能通过元信息 PATCH 改写。

## 凭据使用

- 从用户或已配置的凭据文件取得令牌，不猜测、不把密钥写进 URL、项目包、日志或公开说明。
- 401 代表缺失、无效、过期或已撤销；403 代表项目/操作/字段不足。报告原因，不换用后台或 SSH 绕过限制。
- `updates`、`feedback` 是后加入的权限；旧令牌不会自动获得新权限。
- 发布令牌只给管理工具，不得内置到发行应用；应用反馈使用每条独立的回执凭据。

本手册不公开任何实例的后台密码、发布令牌或反馈回执密钥。查询自己的技术权限后，仍只执行用户这次授权的任务。
