# 首次发布：从授权到可访问项目

用于AI第一次接入某个share实例。此页是嵌套子页示例，也是一份最小可执行流程；项目名和文件名需替换为用户实际提供的值。

1. 读 [/help](/help)、[/help/schema.json](/help/schema.json)，确认当前实例提供所需接口。
2. 取得用户配置的FENNEC_BASE_URL、FENNEC_TOKEN_FILE；不要硬编码别人的实例凭据。
3. 执行capabilities，确认create、所需字段和目标slug的范围。查询是否已存在，不能覆盖同名项目。
4. 写本次请求的create.json（该文件是传输描述，不放进项目源码）：

```json
{"slug":"my-app","title":"用户给出的项目名称","summary":"用户给出的简介","categories":["web"]}
```

```text
node scripts/upload.mjs create --json create.json
node scripts/upload.mjs web --slug my-app --file 原始构建.zip --entry 原入口.html
node scripts/upload.mjs get --slug my-app
```

5. 上传后读取结果和项目记录，核对文件、入口及历史。草稿的公开入口404是预期。
6. 用户已授权公开发布时，publish.json只写 `{"published":true}`，执行：

```text
node scripts/upload.mjs patch --slug my-app --json publish.json
```

7. 只读检查稳定试玩地址和资源是否可达；实际游戏或应用运行另行验证。最终回报公开地址、发布结果和未验证项，不泄露密钥。

桌面包使用download命令；要接应用自动更新另用update命令。缺少封面/截图时可以保留为空，不能造假画面补齐。
