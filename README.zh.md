# Flow Local MCP 0.1.0

在本机把一个独立的 Google Flow 项目接进支持 MCP stdio 的 Coding Agent。MCP 和 CLI 共用同一套作业、额度限制和浏览器驱动。工具本身不调用 LLM，不做代理服务器，也不会把任务偷偷转到按量计费 API。

**交付状态：** MCP、CLI、SQLite 作业记录和 Playwright 驱动可运行。随包配置里的 `data-demo-*` 是测试夹具，不是已验证的 Google 生产控件。真正接到 Flow 前，需要为你的网页版配置一次界面绑定并人工验收。没有登录或测试你的 Google 账号，没有消耗真实配额。别把这个版本当成开箱即用的 Flow 插件。

## 真实 Flow 网页接入进展

2026-12-12 在 Windows 的独立 Chrome 会话中，已在空白项目**人工端到端**验证 Nano Banana 3、1K、x1。设置面板显示“Generating will use 0 credits”，最终下载菜单选 `1K Original size (1K)`，文件是 1344×756 的原生 JPEG。没有把这次人工提交当作 MCP 自动提交成功。

当前网页与通用示例不同：积分报价只在设置浮层内；完成时网格卡片把完整提示词换成短标题，详情页才有完整提示词；下载进入详情页后需要明确选取 Original 而不是 Upscaled。要在当前网页检查已有作品，从 [网页校准示例](flow.config.web-inspection.example.json) 配置一个明确项目及专用 Chrome，`flowWebInspection: true` 搭配 `liveUiEnabled: false`。这会启用：

- `flow_doctor`：暂时打开、核对并恢复标准设置浮层，返回当前模型、分辨率、份数和页面报价；不发生成请求。
- `flow_web_verify_result`：在这个项目中，用明确媒体 ID 和原始提示词做精确核验，不把详情页历史回传给 Agent。
- `flow_web_download_original`：重新核验同一媒体与提示词，选择原生 1K 下载到 `outputs/web-originals/`；不升频，不新生成。

对应 CLI 是 `doctor`、`verify-web-result MEDIA_ID SPEC.json` 和 `download-web-original MEDIA_ID SPEC.json`。媒体验证仅接受 UUID；不是详情路由末尾的编辑器 ID。结果缺失、提示词不匹配、页面跳转到别的项目、原图菜单歧义均拒绝，不猜测。这份示例仍默认只读，不会打开自动生成。

### 受控文生图提交（预览，默认关闭）

真人网页适配只允许一个专用项目原生 UUID、标准编辑器、Nano Banana 3、1K、16:9、x1、无引用文件。若你明确希望从 MCP 提交，在同一份本地配置中启用 `flowWebInspection`、`flowWebSubmit`、`liveUiEnabled`，保持 `allowedKinds: ["image"]`，两项积分上限都是 0，按自己的需要配置次数上限。示例不自动启用，也不替你改网页系统设置。图像模式、分辨率、输出份数由当前页面真实选项复核，匹配不上请在专用项目中一次设好。

`flow_plan → flow_submit → flow_status(refresh=true) → flow_download`。仍使用同一个 job ID、同一规范和有界报价，不自动重发。计划默认采用 1K，前端生成按钮只在页面报价两次均为 0、模式/提示词/现有结果都一致时点击一次。Operator 模式仍由本人在本地 CLI 明确批准；长期零积分工作流可自行配置受信任的客户端和单独次数上限，不需要每个对话反复授权浏览器。挂起卡片只是网页回执，不是实扣凭据。无回执返回 unknown，之后只能查询原任务或人工确认。保护期间（无明确完成至多保留约 60 秒）不会因为空闲或 MCP 释放命令关掉浏览器；强制退出程序或断电不在保证范围内。

### 之后是否每张都要开浏览器

Computer Use 用于实际页面验收和临时人工带路，不是每单的运行引擎；让 MCP 调用本地的 Playwright 驱动即可。一个长驻 stdio MCP 实例按需启动**一个专用有界面 Chrome 会话**，共用页面，默认空闲 180 秒后关闭；`flow_release_browser` 可立即释放，保留登录。隔一段时间再用会重开这个实例、不要求每张登录一次。与之不同，每次直接启动独立 CLI 进程会在该进程结束后释放浏览器。浏览器正在使用时不会再起第二个；接入普通日用 Chrome 或复用用户选定标签页不属于这一版。

## 支持到哪

| 工作流 | 0.1.0 状态 |
|---|---|
| Nano Banana 3 文生图 | 标准编辑器适配与离线真实浏览器夹具；真实页面绑定与账号生成待验 |
| 参考图编辑 | 已实现显式附件目录、文件摘要、输入和已附加缩略图校验；不支持需要复杂素材库弹窗的页面。若真实 UI 需要再次点 “Add to prompt”，0.1 会停，不猜 |
| 视频 | 可绑定文生视频及单途径参考图上传，核对模式、明确模型、配置时长／比例、逐次费用和 x1。没有首尾帧分槽或延长工作流。真实扣点待单独同意验证 |
| 深度图 | 实验性 NB3 一图参考编辑，把深浅约定放进提示词，标记 `prompt_estimate`；不是 Flow 原生深度功能或测距 |
| Image Extract、SVG Editor | Google 网页有官方模板；此版没有自动化专属模板操作或多产物收取，仍在网页上手动用。不会冒充普通参考图、单个 PNG 或自动尝试同名工具 |
| 下载 | 只取已匹配的完成卡片；需唯一同源最终下载链接与对应媒体格式。不点击分享，不绕过下载菜单。SVG 原生下载未接入 |

官方能力和额度，以及方案对照，见 [研究报告](docs/RESEARCH.zh.md)；本地用例与时延见 [验证记录](docs/VALIDATION.zh.md)。真实账号菜单、界面版本和套餐请以当时页面为准。

## 先本地跑通，不连 Google

需 Node.js **22.13+**、npm、桌面版 Chrome/Edge。推荐 Node 24 LTS。先在解压目录运行：

```powershell
npm ci --ignore-scripts
node src/cli.mjs --help
npm test
```

如果开发测试环境没系统浏览器或测试显示跳过浏览器用例，执行 `npx playwright install chromium` 后再测；或者把自己的可信 Chromium 可执行文件指定给测试。例如 Windows PowerShell：

```powershell
$env:FLOW_TEST_CHROMIUM = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm test
npm run bench
```

测试使用环回夹具或假适配器，不请求 Google。测试服务器不属于运行时；MCP 不允许代理任意地址。

## Windows 首次配置（先选空项目、0 积分）

1. 把 `flow.config.example.json` 拷成 `flow.config.json`。将 `targetUrl` 换成你自己专门为 MCP 建的 Flow 测试项目地址，只填 `https://flow.google.com/project/<项目ID>`，不带查询参数。旧 Labs 格式只在实际浏览器仍停留同一旧地址时可用，浏览器跳转到新地址就更新配置，不能自动换项目。
2. 退出这个 MCP 占用的浏览器。不要复制平时的 Chrome 配置；用普通 Chrome 在单独目录手动登录。Chrome 可执行文件的位置因安装方式而异：

```powershell
$profile = (node src/cli.mjs profile | ConvertFrom-Json).profileDir
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
& $chrome "--user-data-dir=$profile" 'https://flow.google.com/'
```

   正常完成 Google 登录和任何安全验证。遇到登录拦截、资格或风控提示就停，交给本人处理，别调整风控或把登录态交给服务。进目标项目，选**标准编辑器**、所需模型与 x1，清空旧草稿和参考图。关闭这个专用 Chrome 实例后才能交给工具。别同时用网页和 MCP 操作同一个项目。

3. 按 [绑定说明](docs/BINDINGS.zh.md) 更新 `bindings`。执行 `node src/cli.mjs doctor` 只读验证。没有数字总价、已加载的历史结果基线、可证明结果归属、唯一生成控件，或要求确认但流程没绑定时，保持停用；**不要伪造数字或用余额推算**。维护者第一次应在可看到浏览器的情况下逐项核对身份、附件、模型与页面费用。
4. 只有你确认使用方式符合 [Google 条款](https://policies.google.com/terms)和 Flow 当前机器可读限制后，才启用 `liveUiEnabled: true`。若不允许，保留关闭，用网页手动跑。首轮保持 `maxCredits: 0`、`perJobCredits: 0`，只用非敏感测试提示词。

```powershell
node src/cli.mjs plan first-image-20261212 prompt.example.json
# <jobId> 用上一步返回值；本地终端核对这份 JSON 后再批准
node src/cli.mjs approve <jobId> prompt.example.json
node src/cli.mjs submit <jobId> prompt.example.json
node src/cli.mjs status <jobId> --refresh
node src/cli.mjs download <jobId>
```

`run REQUEST_ID SPEC.json` 把前三步合成一个**本机终端**命令，等价于本人批准这份文件所列输入和额度。重试同一任务保留同一个 `requestId`；换任务才换 ID。重复 ID 配不同内容会报错，不会重新点击。

## 接 Coding Agent

把下面的绝对路径改成实际解压目录。只有 stdio，没有监听端口。使用支持 `mcpServers` 的客户端：

```json
{
  "mcpServers": {
    "flow-local": {
      "command": "node",
      "args": ["C:/tools/flow-local/src/cli.mjs", "--config", "C:/tools/flow-local/flow.config.json", "mcp"]
    }
  }
}
```

对于 TOML 配置形式：

```toml
[mcp_servers.flow-local]
command = "node"
args = ["C:/tools/flow-local/src/cli.mjs", "--config", "C:/tools/flow-local/flow.config.json", "mcp"]
```

Agent：`flow_plan → flow_submit → flow_status(refresh=true) → flow_download`。另有 `flow_doctor` 与 `flow_release_browser`。同进程的短期计划缓存可让 `flow_submit` 只传 `jobId`，不用模型重发长提示词；重启或缓存过期需再给同一规范。需要确认时请用户对同一个 JSON 从本地终端做 `approve`，而不是让 Agent 伪造授权。

- **默认人工批准一次**：计划离线，无上传，无费用。批准核对完整规范和附件内容。提交开始后可能先把附件上传到 Google，再获得最终按次报价；即使后面价格不通过也不会撤销已上传内容。确认前应知道这点。
- 如你拥有并信任调用者，可在本地配置选择 `policy.mode: "trusted-client"`，保留单任务、滚动 24 小时积分及次数上限。所有从这个 stdio 实例调用提交的 Agent 均属同一信任范围；没有应用层用户认证，不要接到公网或允许不可信进程调用。多个 MCP 客户端可共用作业记录，但同一时间仅一端占用浏览器，必要时先 release。
- 运行器只写指定状态目录和输出目录。不要把资料、聊天导出、登录会话或其他隐私材料放进附件目录。浏览器配置本身包含正常登录状态；不复制、不往云服务上传、不要纳入 Git。私有任务 JSON 放进默认已忽略的 `jobs/`；作业账本只保存提示词摘要，不存原文；仍包含模型、时间、结果 ID 等本地记录。助手客户端自身保留什么，不由本项目控制。
- 不调整生成确认、账号安全选项、请求频率限制；遇到变化、验证码或限速即停。模型明确选择，不自动切换；默认提交最多一个结果。Google 的 0 积分并不表示不限次数。
- 专用浏览器懒启动，空闲默认 180 秒退出；可以由客户端释放后手动登录。网页有未清空草稿时不要用脚本覆盖。若准备中断留下草稿或已上传附件，原地人工检查，再重试**未点击**的作业。

## 卡住时

| 状态 | 下一步 |
|---|---|
| `planned` / `NOT_APPROVED` | 在本地核对并批准原 spec，或者继续让它保持离线 |
| `blocked` | 未尝试提交。根据安全错误修复页面或成本；如对应 spec、附件或绑定变了，计划新 ID |
| `submitted` | 只是执行了一次点击，不等于已扣点或完成；用 `status --refresh` 查 |
| `unknown` / `ambiguous` | 未知可查同一个 ID；出现明确歧义后需人工核对，不会因旧卡滚出列表就自动认新。不要重新点击或换 ID 赌一次 |
| 没有明确结果、且你已在 Flow 核对 | 本地运行 `abandon JOB_ID --checked-flow` 释放互锁；这不会取消、撤销费用或删除 Flow 上的任何东西 |
| `LOGIN_REQUIRED` / `CHALLENGE_REQUIRED` / `RATE_LIMITED` | 人工恢复正常状态，不会自动求解或继续重试 |
| `UI_CHANGED` / `QUOTE_UNAVAILABLE` | 重新确认布局和实际 UI 报价。看不清不提交，不降级到私有接口 |
| `PROFILE_BUSY` / `BUSY` | 确认专用 profile 已从普通 Chrome 退出，释放另一个 MCP 的独立浏览器；有正在执行的作业时先查状态 |

是否扣点以 Google 显示为准。遇到可能已提交的故障，本地保守计入尝试；保留记录，别删库当作重试手段。

## 维护

- `src/config.mjs` / `src/assets.mjs`：输入域、档案、引用文件和摘要。
- `src/controller.mjs` / `src/store.mjs`：校验、审批、写前记录、故障恢复、跨进程互锁。
- `src/browser.mjs`：唯一的页面适配层，不接触 cookie/token、内部网络接口或任意站点。
- `src/mcp.mjs` / `src/cli.mjs`：两个入口、同一核心。STDIO stdout 只承载 MCP 帧。
- `test/`：协议、内部状态、真实 Chromium 夹具及基准。扩展真实页面适配时，先保存不含用户素材的最小合成 DOM，再补“出错不点击”和“旧卡片不误收”回归。
