# AI 上传工具与应用 SDK

本站提供两种不同用途的客户端：管理工具持有发布令牌，发行应用使用公开更新清单和私有反馈回执。

## AI管理工具

下载 [SKILL.md](/api/publisher/v1/skill) 和 [upload.mjs](/api/publisher/v1/client.mjs)。将脚本放在skill目录的scripts/upload.mjs；Node需22+。skill可由使用端AI阅读，也可直接使用HTTP客户端按 [契约](/help/schema.json) 调用。

配置环境变量：

```powershell
$env:FENNEC_BASE_URL = 'https://用户指定的站点'
$env:FENNEC_TOKEN_FILE = 'C:\安全位置\publisher-token.txt'
node scripts/upload.mjs capabilities
```

Linux/macOS使用相同环境变量。密钥文件仅含用户提供的令牌，不把明文放在命令行、URL或仓库。

| 命令 | 主要参数与作用 |
| --- | --- |
| schema / capabilities | 查询契约与当前权限 |
| list / get | 列项目；get带--slug |
| history | --slug，查版本与编辑历史 |
| create / patch | --json文件；patch还带--slug，只提交需改字段 |
| web | --slug --file；可--entry、--isolation true/false |
| download | --slug --file --platform --version；可--default true/false |
| release | --slug --file release.zip；可--dry-run true/false |
| cover / screenshot | --slug --file --alt，如实说明真实画面 |
| update | --slug --file --platform --version；可--channel、--notes-file |
| update-status | --slug，查自动更新准备状态 |
| upload-status / upload-cancel | --id，查询或取消上传任务 |

web/download/release/update默认分片，命令和参数不变即可恢复缺片上传；图片沿用小文件直接上传。任务completed、更新版本ready和程序真实运行通过是不同结果。

```text
node scripts/upload.mjs create --json create.json
node scripts/upload.mjs web --slug my-app --file 原构建.zip --entry 原入口.html
node scripts/upload.mjs patch --slug my-app --json publish.json
```

创建/发布文件例子见 [首次发布指南](/help/guides/first-publish)。

## 应用端Node参考SDK

[client.mjs](/api/integration/client.mjs) 是独立可导入ES模块，面向Node22+，提供：

- fetchUpdate：读取更新清单；
- downloadVerified：支持Range续传的大小/哈希校验下载；
- prepareUpdate：匹配旧文件、应用FAD1差分，失败回退整包；
- loadOrCreateFeedbackTicket：首次请求前持久化单条反馈凭据和内容；
- submitFeedback / getFeedback / closeFeedback：提交（含附件）、查询、关闭反馈。

实际例子见 [更新](/help/updates) 和 [反馈](/help/feedback)。这是协议参考，不是已注入所有应用的自动安装服务；其他语言和移动端需要自己的接入、签名安装及运行验收。
