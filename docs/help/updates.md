# 应用自动更新与增量发放

普通下载发布和自动更新发布是独立动作。用户明确要求发放应用更新时，使用updates权限或admin的“版本更新”。不会自动修改现有应用或项目资料。

## 发布

```text
node upload.mjs update --slug my-app --file MyApp-1.2.0.exe --platform windows --version 1.2.0 --channel stable --notes-file notes.txt
node upload.mjs update-status --slug my-app
```

文件通过分片上传。后台也可选择已有下载文件，以其平台/版本发布。平台、渠道和版本确定后，同版本不可换成其他字节；重复同文件返回已有记录。

只有ready记录进入清单；building时保留之前已就绪的版本。生成失败但整包有效，或补丁收益低时发放整包。首次版本只有整包。interrupted/failed记录需核查后以新版本号发布，当前没有重试同版本构建按钮。

## 清单与下载

```text
GET /api/updates/:slug/:platform/:channel/latest.json
GET /api/updates/:slug/releases/:id/full
GET /api/updates/:slug/releases/:id/delta
```

项目需已上架；产物不可变，支持HEAD/Range。隐藏某版本会从清单/前台记录移除，但保留已有产物链接；整个项目下架后入口停止提供。

```json
{
  "schemaVersion":1,"project":"my-app","platform":"windows","channel":"stable","version":"1.2.0",
  "notes":"更新说明","publishedAt":"UTC时间",
  "full":{"fileName":"MyApp-1.2.0.exe","size":123456,"sha256":"整包哈希","url":"/api/updates/.../full"},
  "deltas":[{"algorithm":"fad1","fromVersion":"1.1.0","baseSha256":"旧文件哈希","fileName":"1.1.0-to-1.2.0.fad","size":23456,"sha256":"补丁哈希","url":"/api/updates/.../delta"}]
}
```

客户端仅在旧版本和旧文件SHA都匹配时选择差分，验证补丁、重建完整文件后再次验证目标大小和SHA。没有合适补丁、差分损坏或重建失败时下载完整包；用户取消不触发整包回退。

## 算法与边界

FAD1使用gzip封装的原文件区间复制/新增字节指令。生成器使用64 KiB块复用，默认只针对同平台/渠道最近ready版本生成补丁；补丁需小于整包60%且实际重建校验通过，比例可在后台配置。压缩包和插入偏移可能导致复用率低，不保证每版都有小补丁。

网页不探测访客本机安装状态。提供的 [Node参考SDK](/api/integration/client.mjs) 只交付校验后的新文件，不替换运行中的程序；签名、安装、备份、回滚和重启由宿主或安装器处理。

```js
import { prepareUpdate } from './client.mjs';
await prepareUpdate({
  manifestUrl:'https://share.example.com/api/updates/my-app/windows/stable/latest.json',
  project:'my-app', platform:'windows', channel:'stable', currentVersion:'1.1.0',
  baseFile:'./MyApp-1.1.0.exe', output:'./incoming/MyApp-1.2.0.exe'
});
```

更多工具见 [客户端](/help/clients)，管理接口见 [后台](/help/admin)。
