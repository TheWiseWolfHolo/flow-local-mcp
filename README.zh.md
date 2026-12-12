# Flow Local MCP

[English](README.md) · [首次配置](#首次配置) · [接入编码助手](#接入编码助手) · [提交一张图](#提交一张图) · [故障处理](#故障处理) · [MIT](LICENSE)

在本机把一个 Google Flow 项目接入支持 MCP 的编码助手。你可以直接问「现在用的是什么模型，生成一张要多少积分？」，也可以核对已有作品的完整提示词、保存 1K 原图。命令行和 MCP 共用同一份本地任务记录。

**默认不生成。** [网页示例配置](flow.config.web-inspection.example.json)只启用检查与原图下载。主动开启提交后，当前预览版只接受 **Nano Banana 3 纯文生图，1K、16:9、x1，且网页报价为 0 积分**。报价不等于实际账单，也不代表次数不限。参考图编辑、图层分离、SVG、深度图和视频还不能通过这套网页流程自动完成。

## 首次配置

准备 Node.js 22.13 以上版本（推荐 24）、npm、桌面版 Chrome 和能使用 Flow 的 Google 账号。下文使用 Windows PowerShell，网页适配的是英文桌面界面。

### 1. 安装并打开专用浏览器

```powershell
git clone https://github.com/TheWiseWolfHolo/flow-local-mcp.git
cd flow-local-mcp
npm ci --ignore-scripts
if (-not (Test-Path flow.config.json)) { Copy-Item flow.config.web-inspection.example.json flow.config.json }

$dir = (node src/cli.mjs profile | ConvertFrom-Json).profileDir
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
& $chrome "--user-data-dir=$dir" --new-window 'https://flow.google.com/'
```

如果 Chrome 装在其他位置，把 `$chrome` 改为实际的可执行文件路径。已有本地配置时跳过复制步骤。请选文件名带 `web-inspection` 的示例，另一个 `flow.config.example.json` 用于演示通用控件绑定，不能直接操作真实 Flow 网页。

### 2. 登录并指定项目

1. 在新窗口里自行登录 Google，完成需要的安全验证。新建一个专用 Flow 项目，或打开已有的专用项目。不要复制日常 Chrome 的用户数据。
2. 关闭 Flow Agent，切到标准编辑器，选择 Image、Nano Banana 3、1K、16:9、x1，清空草稿和参考图。
3. 把 `flow.config.json` 的 `targetUrl` 改成该项目的完整地址，格式为 `https://flow.google.com/project/<项目 UUID>`。不要附加查询参数、片段或作品详情路径。保留 `bindings: {}`。
4. 关闭这个专用配置下的所有 Chrome 窗口，日常浏览器不用关。在仓库目录运行 `node src/cli.mjs doctor`。

看到 `pageReady: true` 和 `settings` 就表示已读到页面。此时 `ready: false` 是正常的，它表示**尚未启用生成**。`settings.credits` 是当前页面的报价，不是账户余额。

**以后每次都要自己开浏览器吗？** 不用。一个常驻 MCP 进程按需启动并复用专用 Chrome，默认空闲 180 秒后关闭。首次登录要开窗口；登录后若想不弹窗，在本地配置里加 `"browserHeadless": true`，重启 MCP 并运行 `flow_doctor` 验证。无头仍会运行 Chrome，但不会接管日常浏览器。遇到登录或验证时，先释放专用会话，再由本人开窗口处理；不会自动弹窗或重试提交。连续操作尽量用同一个 MCP 进程，而不是每一步都另开 CLI 进程。

## 接入编码助手

从下面两种格式中选一种，两个示例路径都换成实际的**绝对路径**。项目使用本地 stdio 通信，不需要启动 HTTP 服务。改完配置后重启对应的 MCP 服务。

**支持 `mcpServers` 的 JSON 客户端**

```json
{
  "mcpServers": {
    "flow-local": {
      "command": "node",
      "args": ["C:/tools/flow-local-mcp/src/cli.mjs", "--config", "C:/tools/flow-local-mcp/flow.config.json", "mcp"]
    }
  }
}
```

**使用 TOML 的客户端**

```toml
[mcp_servers.flow-local]
command = "node"
args = ["C:/tools/flow-local-mcp/src/cli.mjs", "--config", "C:/tools/flow-local-mcp/flow.config.json", "mcp"]
```

先试一句：「用 `flow_doctor` 告诉我现在的模型、分辨率、比例、出图数量和积分报价，不要生成。」

| 目的 | MCP 工具 | 命令行（接在 `node src/cli.mjs` 后） |
| --- | --- | --- |
| 读取项目设置和报价 | `flow_doctor` | `doctor` |
| 按完整提示词核验已有作品 | `flow_web_verify_result` | `verify-web-result MEDIA_ID SPEC.json` |
| 重新核验并下载 1K 原图 | `flow_web_download_original` | `download-web-original MEDIA_ID SPEC.json` |
| 离线创建或复用任务 | `flow_plan` | `plan REQUEST_ID SPEC.json` |
| 提交已批准的任务 | `flow_submit` | `submit JOB_ID SPEC.json` |
| 查看本地记录，按需刷新网页 | `flow_status` | `status JOB_ID [--refresh]` |
| 下载已确认完成的任务结果 | `flow_download` | `download JOB_ID` |
| 释放专用浏览器，保留登录状态 | `flow_release_browser` | 进程退出时自动释放 |

### 只下载已有图片

两个 `flow_web_*` 工具使用 `mediaId` 和 `expectedPrompt`。前者是网格中对应图片的 `data-media-id`，**不是**详情页地址末尾的编辑器 ID；后者是完整原文，不是网格短标题。若拿不到可靠的媒体 ID，请在网页手动核对，不要猜。

要保存原图时直接调用下载工具即可，不必先单独核验。CLI 从 JSON 文件的 `prompt` 字段读取原文。下载命令会核验详情页，只选 `1K Original size (1K)`，保存到 `outputs/web-originals/`，不触发放大或新生成。

## 提交一张图

仅在账户与服务规则允许时启用。将 `flow.config.json` 中的 `flowWebSubmit` 和 `liveUiEnabled` **同时**改成 `true`。保留 `flowWebInspection: true`、`allowedKinds: ["image"]`，以及 `policy` 下两项为 0 的积分上限。重启 MCP，再运行 `doctor`，确认 `ready: true`，并核对比例、数量和报价。

默认 `operator` 模式要求你在本机交互终端批准同一份任务。先打开[示例请求](prompt.example.json)确认内容，再逐行运行。**`submit` 会尝试在真实网页上生成图片。**

```powershell
$job = node src/cli.mjs plan first-image-01 prompt.example.json | ConvertFrom-Json
$job
node src/cli.mjs approve $job.jobId prompt.example.json
node src/cli.mjs submit $job.jobId prompt.example.json
node src/cli.mjs status $job.jobId --refresh
# 仅当 state 为 completed：
node src/cli.mjs download $job.jobId
```

- **从 MCP 发起：** `flow_plan` 接收 `requestId` 和 `spec`，不打开网页。你在终端用返回的 `jobId` 和同一份 JSON 执行 `approve` 后，助手再调用 `flow_submit`。同一进程可暂存任务内容，缓存过期或重启后需重新提供原始 `spec`。随后按 `nextAction` 操作，通常是 `flow_status` 加 `refresh: true`。
- **区分两个 ID：** `requestId` 是调用方给这次请求起的名字，同一操作重复调用时保持不变。`jobId` 是本机生成的任务编号，用来批准、提交、查询、下载。请勿用新 ID 重试一个可能已经提交的任务。
- **减少日常确认：** 示例配置的批准有效期为 20 分钟，滚动 24 小时最多尝试 5 次。若所有调用方都可信，可将 `policy.mode` 设为 `trusted-client`，允许它们直接提交。该模式对能调用此服务的所有客户端生效，仍受次数、报价和任务范围限制。请勿对公网开放。

## 故障处理

| 现象 | 下一步 |
| --- | --- |
| `LOGIN_REQUIRED`、`CHALLENGE_REQUIRED`、`RATE_LIMITED` | 暂停操作。需要登录或验证时，释放专用浏览器后按首次配置的方式重新打开，由本人处理；遇到限流则等待恢复。 |
| `PROFILE_BUSY`、`BUSY` | 检查是否有另一窗口或进程占用专用配置，或项目已有任务。刚提交后，浏览器可能再保留约 60 秒以等待结果。 |
| `UI_CHANGED`、`blocked` | 核对项目、英文界面、编辑器模式、图片设置、报价与草稿。页面变化或报价不明确时不要强行提交。 |
| `submitted`、`pending`、`unknown` | 点击不等于完成。用原 `jobId` 刷新状态，不要再生成。 |
| `ambiguous` | 网页证据不足以认定结果归属。手动查看项目，若明确找到了图片，可按上文用媒体 ID 和完整原文核验、下载。直接下载不会自动改变原任务状态。 |

人工核对完 Flow 后，如需解除本地任务占用，可以在本机终端执行 `node src/cli.mjs abandon JOB_ID --checked-flow`。这不会取消 Google 端的任务、删除作品或退还积分。

**实际验证范围：** 在 Windows 的真实 Flow 页面上，一张手动生成的图片已通过 MCP 核验并下载。另一次自动提交只点击了一次，页面报价为 0 积分，最终生成一张图片。当次初始回执为 `ambiguous`，之后单独通过只读核验匹配完整提示词并取回原图。该次实测没有验证从提交到下载的全自动闭环。

## 隐私与开发

默认配置将登录状态和任务库放在 `.flow/`。本地任务库保存提示词摘要、模型、时间和结果标识等信息，不保存提示词全文。真实生成仍由 Google 处理，MCP 客户端也可能保留输入。不要把 `.flow/`、`flow.config.json`、`jobs/`、`inputs/`、`outputs/` 或含私人信息的截图、链接、日志上传到仓库。

`npm test` 使用本地测试数据，不调用真实 Google 账号。若浏览器测试被跳过，可用 `npx playwright install chromium` 安装测试浏览器，或设置 `FLOW_TEST_CHROMIUM` 指向可信的可执行文件。`npm run bench` 比较冷启动与复用浏览器的本地开销，不代表 Google 的出图速度。

独立项目，与 Google 无隶属关系。采用 [MIT 许可证](LICENSE)。
