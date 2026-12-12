# 0.1.0 验证记录

日期：2026-12-12。环境：Linux x64、Node 24.24.0、Playwright 1.66.0、Chromium 158.0.8127.0。Windows 也已实测：Node 24.22.3、机器上的 Chrome，44 项测试全部通过。GitHub 仓库有 Windows/Linux CI。下文记录了后续真实 Flow 测试。

## 已验证

- `npm test`：**44 通过、0 失败、0 跳过**。其中 18 项在真实 Chromium 打开环回合成页面，另有 1 项浏览器地址隔离、22 项核心控制器、3 项 MCP stdio/CLI 与 URL。
- 浏览器：正常模式／模型与引用绑定；提交前和鼠标派发过程中报价或正文变化；重复按钮、旧草稿、输出份数不符、登录与验证挡板、错误项目跳转、错误卡片、唯一下载。
- 作业：16 路并发重复提交只有一次点击；独立 Node 子进程在点击阶段退出后，另一进程保留不确定状态且不会重发；绑定、额度或附件变化不会复用审批；旧卡片不会误收；停用实网提交为默认。
- 协议：另起进程通过官方 TypeScript MCP 客户端握手、列工具、重复计划与读取状态；计划可离线；未批准的提交不会拉起浏览器或上传文件。
- npm 依赖安装及锁文件已验证；当次 `npm audit --omit=dev` 返回 0 条已知通报，不等同于安全审计。

## 实测性能，仅计本机操作

非 Google 网页、非 Google 生成时间；不据此换算线上吞吐或 LLM 省了多少 token。

| 路径 | 样本 | P50 | P95 |
|---|---:|---:|---:|
| 计划 → 模拟提交 → 定位结果，冷启 Chromium | 20 | 171.27 ms | 230.47 ms |
| 同一工作量，复用页面 | 20 | 50.11 ms | 65.31 ms |
| 只读 doctor，冷启 | 7 | 97.45 ms | 127.38 ms |
| 只读 doctor，浏览器已复用 | 35 | 1.63 ms | 3.26 ms |
| SQLite 离线新建计划 | 300 | 0.124 ms | 0.266 ms |
| 同一请求 ID 重复计划 | 500 | 0.032 ms | 0.076 ms |
| 只读本地状态 | 1,000 | 0.017 ms | 0.038 ms |

生成链的中位本地开销低约 **3.42 倍**。只读组 42 次调用触发 7 次加载、0 次点击，每个返回 175 字节（紧凑 JSON、不含 MCP 包装）。冷启组不含 Node 启动、首次创建浏览器资料或退出。样本有限，未测运行内存和不同上游工具的实测吞吐，未作同机横向性能结论。

```sh
FLOW_REQUIRE_BROWSER_TESTS=1 npm test
npm run bench
FLOW_REQUIRE_BROWSER_TESTS=1 FLOW_BROWSER_BENCH=1 node --test --test-name-pattern="fixture benchmark" test/browser.test.mjs
```

没有 Playwright 安装的 Chromium 时，可通过 `FLOW_TEST_CHROMIUM` 指定可信本地测试浏览器。实际 Flow 需在用户允许的专用 Chrome 配置里，用空项目完成只读绑定，再验证一次 0 积分 1K 图像、关联、下载和复用。后续才测另有预算的视频与待开发的图层/SVG 适配。

## 同日追加的实网验收（独立 Windows Chrome 配置）

- 用户明确允许一次、上限 0 积分的测试。空白项目切到标准模式，核对 Nano Banana 3、1K、x1 和“Generating will use 0 credits”，人工浏览器工具只点一次。完成后从详情 Download media → 1K Original size (1K) 下载原图：JPEG，1344×756，387,553 字节。没有升频或补跑。
- 将专用浏览器正常退出后，用登录仍然有效的配置运行本机 MCP。对同一张已完成图，按图块稳定媒体 ID 进入不同 ID 的编辑器详情，再校验原提示词摘要。MCP 从同一原图选项下载并验证，所得文件与浏览器人工下载的 SHA-256 一致。MCP 过程中没有发送第二次生成请求。
- 网页专用检查例程经真实 MCP 握手读取 Image、Nano Banana 3、1K、x1、16:9 和页面报价 0。它不将短标题当作提示词，不把编辑器 URL 猜成媒体 UUID。实网自动生成仍关闭；Windows 同版本 52 项离线测试全通过。
