# 网页试玩与 WebGL

完整构建内容作为目录或ZIP发布，包括原入口HTML、Build、TemplateData、StreamingAssets及实际资源。资源用相对路径，避免 `/assets/...` 指向share根目录。

## 入口与托管

- 原单文件HTML保留原名，例如 `游戏试玩.html`；不要改为index.html。
- ZIP可自动找index.html；非标准入口用 `?entry=<原相对路径>`、整包的web.entry或CLI的`--entry`指定。
- `/play/:slug/` 跳到不可变发布目录，旧页面继续取原版本资源。
- SPA history路由需要显式spaFallback；缺失JS/CSS等资源不会被伪装成HTML。
- 这是静态文件托管，浏览器可以执行JavaScript、Canvas、WebGL、Wasm、Web Audio和本地存储。

## Unity Web 构建

支持未压缩资源；`.wasm`使用application/wasm，`.gz`/`.br`附对应Content-Encoding并使用原资源MIME。`.unityweb`保持原样，交由Unity解压回退逻辑处理。

需要SharedArrayBuffer/多线程时，在发布时开启 `crossOriginIsolation:true` 或客户端 `--isolation true`。此设置随版本保存；开启后使用COOP/COEP，公网需HTTPS，外部资源需允许相容CORS/CORP。普通包默认关闭，以免影响已有外部资源。

```text
node upload.mjs web --slug my-app --file 原始构建.zip --entry 游戏.html --isolation true
```

网页包仍需适配子路径与目标浏览器。应用自己的后端、服务器模拟、登录服务和跨域资源不由share自动提供。HTTP资源可达不等于游戏真实运行或移动设备表现已验收。
