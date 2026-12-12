# Google Flow MCP｜接入路线、额度与验收

核查日期：2026-12-12 · 对象：桌面浏览器上的 Google Flow · 本项目为独立实现

**要优先使用订阅里的 Flow 额度，首选直接操作 Flow 的标准创作界面。** 让 Agent 交代一次任务，程序负责核对项目、模型、数量和价格，然后跟踪同一份结果。把浏览器的每一步都交给模型，会让它反复阅读页面，还可能在一次超时后多点一次生成。若只想批量获取结构化素材、不要求结果保存在 Flow 项目里，官方 Gemini API 更合适，但需要单独核账。

这版交付的是 **可配置的 Playwright 网页适配器、MCP 和 CLI**。它没有接入私有接口或付费 API。本轮研究和本地模拟未登录真实账号，未提交在线生成。Google 发布了某项功能、程序能表达相应请求、在你的账号上完整跑通，是三个不同结论。

## 1. 先确定走的哪份额度

下列数字为核查时的公开上限，不是账户余额，也不应写成永远有效的计费规则。

| 用途 | 官方说明 | 对调用者的影响 |
| --- | --- | --- |
| Flow 生图与图片升频 | [图像限额](https://support.google.com/flow/answer/16729550?hl=en)：当前不扣 Flow 积分；Ultra 的 Nano Banana 3 原生 1K、2K 分别最多 600、300 张/日；2.1 与 2 Lite 合用最多 1,000 张/日 | 0 积分仍消耗日限额，不能理解为无限。按模型或共享池首次使用后 24 小时重置，不按本地午夜重置；不要把各档上限简单相加 |
| Flow 图像工具 | 同一帮助页列出 Ultra 的 Image Extract 最多 120 次/日、SVG Editor 最多 60 次/日 | 不能把工具日限额当作普通生图数。[自定义工具](https://support.google.com/flow/answer/17104535?hl=en)可能另有积分提示，按运行时实际报价处理 |
| Flow 视频 | [Flow 积分](https://support.google.com/flow/answer/16526234?hl=en)：每日 50，Ultra 的 $100 / $200 档每账期另有 10,000 / 25,000。月度余额不结转 | 一次选了多份输出，不能把单份价格当整单价格。本版以单份为边界，不替用户购买或追加额度 |
| 其他 Google 产品 | [Google One](https://support.google.com/googleone/answer/16287445?hl=en)与[Ultra 权益](https://support.google.com/googleone/answer/16286513?hl=en)：各产品基础限额不同，额外购买的 AI 积分可在部分产品间使用 | Flow 额度不是 Antigravity 的基础用量，通用加购积分则可能被不同产品或家庭成员共同消耗。不可从一处余额推导另一处 |
| Gemini API 与 Google Cloud | [AI Studio 方案](https://aistudio.google.com/docs/google-ai-plans)：符合条件的 Ultra 5x / 20x 主订阅人可分别领取每月 $40 / $100 的 Google Cloud 抵扣，外部程序使用付费项目的 API 密钥 | 需自行确认资格、领取、账单账户和剩余金额；家庭共享成员不能据此假定有份额。超过抵扣可能扣款。与 AI Studio 网页日限额、Flow 积分是不同账目 |

**选视频模型时差多少钱？** 以一段 8 秒的 720p 视频为例，按当日 [Flow 报价表](https://support.google.com/flow/answer/16526234?hl=en)，Ultra 用 Veo 3.1 Lite 的常规档是 5 积分，Omni Flash 1.2 是 24 积分。若只需要构图试片，Omni 的 360p 是 8 积分。Omni 在 10 秒以上的部分费率翻倍，故 15 秒 720p 为 30 + 30 = 60 积分。Veo 部分账号可选 0 积分的 Lower Priority 档，不能默认所有 Ultra 账户都具备该选项，更不能在缺货时自动切到收费档。

**预算和余额不是同一个值。** 任务上限是调用人愿意消耗的最多积分；页面报价是当前选择对应的价格；最后扣款看 Google 账户记录。本地账本只能约束经过同一状态目录、同一项目的请求，不能阻止其他设备继续使用。如果页面没有可识别的总价，不能凭文档推测是零。即使最终没有点生成，已在网页中添加的参考图也可能已上传。

## 2. 功能地图：哪些能直接做，哪些需要单独适配

[Google 12 月 8 日公告](https://blog.google/innovation-and-ai/models-and-research/google-labs/google-flow-nano-banana-3/)确认 Nano Banana 3 开始分批上线，新编辑器与 Flow Tools 先在网页提供。[官方模型表](https://support.google.com/flow/answer/16352836)还列出 2.1、2 Lite 和计划 **2026-12-22** 在 Flow 退役的 Pro。不要把 Pro、3 或旧版 2 的名称做成彼此可替换的别名。

| 目标 | Google 已说明的行为 | 本版接入与验收边界 |
| --- | --- | --- |
| 文生图、参考图编辑 | [图像流程](https://support.google.com/flow/answer/16729550?hl=en)的标准提示框能指定模型、添加素材。Nano Banana 3 最多 14 张参考图，支持透明图 | `image` / `edit` 可表达任务。只有绑定能确认当前模式、模型、参考数量、单份输出和报价时才适合提交。上传参考图后生成，不等于原图中未选区域能做到像素级不变 |
| 精确局部编辑 | 编辑器能选择对象、改色、移除；符合条件的多处编辑可合成一次生成。抠除背景和提取对象会立即执行 | 普通编辑不应假装能控制对象选择。立即执行的按钮须在点击前完成授权和预算判断，不能当作无副作用的预览步骤 |
| 图层分离 | Tools → Templates → Image Extract，最多 6 张透明 PNG，可分别下载 | 本版未提供图层提取操作。要单独验证多文件的层次、位置、尺寸和透明度。只出现一个缩略图不能证明已交付一组图层 |
| SVG | 同入口的 SVG Editor 可下载矢量文件或扁平 PNG | 本版未提供 SVG Editor 操作。验收必须拿到实际 SVG，并检查内容结构，不能把 PNG 预览改扩展名。不要自动在网页中执行或渲染未审阅的 SVG |
| 深度图 | [Gemini API 的密集视觉感知](https://aistudio.google.com/docs/image-generation#promptable-dense-visual-perception)明确支持给 Nano Banana 3 输入单张图，按提示生成编码距离的 RGB 图，也能生成实例分割和法线图 | `depth` 是实验性的 `edit` 预设，限定一张参考图和 Nano Banana 3，以近暗远亮的灰度显示相对深度。未查到 Flow 提供同等独立控件的官方说明。不能将估计图解读为米制测量 |
| 高分辨率 | 原生 2K 和升频至 2K 是两件事。Ultra 可对 Flow 生成的原生 2K Nano Banana 3 图片在网页升至 8K，最多 50 次/日；上传图不可直接升频 | 8K 不是创作框的原生分辨率。必须验证资产来源、下载菜单与落盘尺寸，不能把选择 2K、输出 8K 当成一次普通生成 |
| 视频 | [标准视频流程](https://support.google.com/flow/answer/16353334?hl=en)：Omni Flash 1.2 订阅用户可生成 3–15 秒，支持首尾帧、参考素材、视频编辑和 3–10 秒延长；Veo 3.1 Lite 生成 4/6/8 秒，参考素材模式只支持 8 秒，不能编辑或延长视频 | `video` 表达生成请求，并非完整视频剪辑器。首帧和尾帧有各自的输入槽，不能当作无序参考图。延长片段、视频输入、升频和有声结果需独立验收 |

[Flow Agent](https://support.google.com/flow/answer/17093911?hl=en)有独立查询日限额，可以自行选模型、批量处理和整理项目。本项目避免把一个程序化请求再交给网页里的第二个 Agent。若只有 Agent 模式，不能为了自动跑通去修改用户的确认选项。

## 3. 为什么选这条实现路线

### 可借鉴的上游：gflow-cli

已查阅 [ffroliva/gflow-cli 发布提交 v0.117.0](https://github.com/ffroliva/gflow-cli/commit/cd231703cea7135755f73eedf9c8fe6f6812b518)。以下是对该版本公开设计的判断，**没有在真实账号上实测它的吞吐量**。

- **它已解决的不止是调用模型。** [MCP 说明](https://github.com/ffroliva/gflow-cli/blob/cd231703cea7135755f73eedf9c8fe6f6812b518/docs/MCP.md)中，Python CLI 与 MCP 能共享业务逻辑，并以无消费模式限制可见操作。这比用两套脚本分别处理终端和 Agent 更容易保证预算规则一致。
- **最值得保留的是失败语义。** [错误约定](https://github.com/ffroliva/gflow-cli/blob/cd231703cea7135755f73eedf9c8fe6f6812b518/docs/ERRORS.md#L23-L38)区分是否可能计费、下一步和可否重试。生成后下载失败，应该重新找那份结果，不应重新买一次生成。本项目用请求标识、页面结果基线与本地状态区分这些情况。
- **为什么不直接套一层 MCP？** 上游 [架构说明](https://github.com/ffroliva/gflow-cli/blob/cd231703cea7135755f73eedf9c8fe6f6812b518/docs/ARCHITECTURE.md#L366-L395)和 [运行模式](https://github.com/ffroliva/gflow-cli/blob/cd231703cea7135755f73eedf9c8fe6f6812b518/README.md#L26-L49)显示其结合浏览器与非公开请求路径，能减少某些界面交互，却仍存在前端版本分歧、授权状态变化和内部接口改动的维护成本。MIT 许可证不等于 Google 对访问方式的许可。这里借鉴任务组织和异常恢复，不引入这条非公开路径。

### 其他候选

| 路线 | 真正有价值的部分 | 决策 |
| --- | --- | --- |
| [Playwright 库](https://playwright.dev/docs/actionability) | 自动等待控件可操作；[严格定位](https://playwright.dev/docs/locators#strictness)避免对多个候选盲选；[下载事件](https://playwright.dev/docs/downloads)能跟踪落盘 | 用在本地运行时。定位只解决“点到了谁”，还需核对“选中了什么”和“这个结果属于谁”。网页大改时可能需要改代码，而非只换选择器 |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) 与 [Playwright CLI](https://github.com/microsoft/playwright-cli) | 适合初次探索、控件变化后调试；CLI 的短指令有利于减少整页快照进入模型上下文 | 用它们调试有价值，正常生成不需要 Agent 一步步操作浏览器。将通用浏览器权限交给每个调用者也超出 Flow 工具的需要 |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 适合定位网页卡顿、渲染与性能问题。官方明确提醒浏览器数据可能暴露给客户端，性能工具可能对外查询页面网址 | 不作为常驻必需依赖。诊断应在无敏感内容的复现页上进行，不向 Agent 回传个人浏览器快照或原始跟踪文件 |
| Chrome 扩展 + [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) + [本地消息](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) | 可在用户主动授权的标签页上工作，可能节省额外浏览器进程 | 有跨平台安装、授权生命周期、原生宿主维护成本。适合将来做“在当前标签页上运行”，不作为本版安装前提 |
| [Gemini API CLI](https://github.com/google-gemini/gemini-api-cli)、[Gemini API](https://aistudio.google.com/docs/pricing)、[Vertex AI](https://cloud.google.com/vertex-ai/generative-ai/pricing) | 官方契约、结构化回包、无需驱动浏览器。API 对[分层](https://aistudio.google.com/docs/image-generation#layer-decomposition)与[可编辑 SVG](https://aistudio.google.com/docs/image-generation#svg-layering)明确规定了多图层及矢量与预览图的区别 | 未找到能直接消费个人 Flow 图像日限额并保留原项目的公开开发接口。今后若增设 API，应由调用人明确选择独立的项目及预算，绝不在网页路线失败后偷偷切换 |

另外对照了两个同样走网页的独立实现：[ParkSangGwon 固定提交的编辑器](https://github.com/ParkSangGwon/google-flow-mcp/blob/9d651b702b59625982e2f0b4c06230ed553ac18a/src/flow/composer.ts#L415-L457)提示“文件传完”和“引用已附在 prompt”是两步；[hainguyen-keyti 固定版本](https://github.com/hainguyen-keyti/google-flow-mcp/blob/7209ee2a00e32f2b6294ada6087315d8ad1493bb/README.md#L121-L146)把提交前落盘、等待、收取分开，值得借鉴。两者的 UI 观察不应视为所有 Flow 帐号当前都一致。已有的 [Flow2API](https://github.com/TheWiseWolfHolo/Flow2API) 则是兼容 API 服务路线，目标不同；本项目没有改它，也没有引入其认证或代理路径。官方的新一代 [WebMCP](https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/webmcp) 值得跟踪，但未找到 Flow 已暴露可用生成工具的官方证据，不能用浏览器有能力推断具体站点已经提供契约。

## 4. 真正影响可靠性的环节

**目前卡在哪里？** [示例配置](../flow.config.example.json)里的选择器是演示用占位符，实网提交默认关闭。适配器能选择原生下拉框，或核对已经选定的可见标签；这并不意味着它能自动打开任意自定义菜单。若页面只显示积分余额而非本单报价、结果卡不回显提示词，或下载必须先经过“更多 → 格式”多级菜单，当前通用绑定就可能不够。不能用硬编码 0、任意图片节点或账户余额填补这些缺口。

**登录和验证由人完成。** [Flow 入门](https://support.google.com/flow/answer/16353333?hl=en)建议使用桌面 Chromium，要求满足年龄与[地区资格](https://support.google.com/flow/answer/16353544?hl=en)。[Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context)不支持自动化默认 Chrome 用户目录；[Chrome 136 起的调整](https://developer.chrome.com/blog/remote-debugging-port)也限制了在该目录上调试。独立用户目录需要首次登录，但无需把日常浏览器的其他账号交给调用方。它仍包含登录状态，不能提交到仓库、打包或共享。遇到验证、上传条款、限速或异常活动就停下，不改浏览器身份或切账号重试。

**控制外发范围。** [Google 条款](https://policies.google.com/terms?hl=en-US)限制违反网页机器可读指令的自动访问；本项目不是 Google 认证集成，浏览器路线也不代表无条件许可。使用前须确认适用规则。[Flow 数据说明](https://support.google.com/flow/answer/17025472?hl=en)提示，上传内容可能用于改进服务并接受人工审核。仅使用有权上传的样本。[资源管理文档](https://support.google.com/flow/answer/16935308?hl=en)说明分享链接可让他人使用作品，不能以 Share 代替 Download。

**审批不等于进程隔离。** 本地操作人模式下，MCP 工具列表不提供批准命令。如果同一个 Agent 还能任意运行本机命令、编辑配置，它在操作系统层面仍拥有这些权限。不要把这个设计当成对不受信任客户端的硬隔离。

**避免把一次任务跑两次。** 例如，生成视频后浏览器断开，用户最不希望得到的是一个“重试”按钮又扣一次积分。重复同一请求标识应返回原任务；任务内容或参考文件变了，就视作新请求。触发提交后即使没有收到成功响应，也先核对原项目。新卡片有多个、提示回显对不上、切换了项目，都不能把最新的一张当作自己的结果。本地放弃追踪也不代表远端取消或退费。

**把浏览器成本和模型成本分开。** 同一长驻 MCP 进程可在空闲时间内复用浏览器，独立 CLI 进程并不天然共享热实例。比较时记录冷启动、热操作的中位数和第 95 百分位、进程树峰值内存、浏览器启动次数、每单交给 Agent 的返回字节数与重复提交数。单独计时 Google 排队、生成和下载，不能把模拟页响应速度写成线上生图速度。字节数也不等于模型实际消耗的 token。

## 5. 验收顺序与通过标准

以下是**验证清单，不是已通过的线上记录**。模拟网页可以验证自建控件和程序之间的约定，无法证明真实 Flow 页面有同样的控件、可读取的零积分报价或稳定的结果标识。[浏览器测试](../test/browser.test.mjs)使用本地页面验证选择、关联及下载等行为。是否实际执行、有哪些跳过项，以本次运行记录为准。

| 阶段 | 怎么验证 | 通过条件 |
| --- | --- | --- |
| 本地，不开浏览器 | 相同请求标识提交两次计划；再改提示、改一张参考图或换绑定 | 完全相同可复用，改变内容后拒绝复用原审批；计划不上传文件 |
| 模拟网页，不访问 Google | 分别制造报价变化、双候选按钮、已有草稿、错误项目、登录失效、卡片乱序和提交时断开 | 不能确定目标时不点；已进入提交阶段则不盲目重发；不能归属的结果不下载 |
| 真网页，仅检查 | 人工登录独立配置，选空项目、标准创作模式，核对绑定及当前选择 | 模式、模型、数量、报价与结果区域可准确识别。任何一项缺失均记录为待适配，不伪造页面数值 |
| 真网页，首张图 | 获准后用无敏感内容的文字、单输出、0 积分上限请求一张 1K 图 | 与手动页面比对实际模型、唯一新增卡片、原始下载文件。重复查询原任务不新增卡片 |
| 真网页，参考与进阶 | 以自制色块图测试编辑和深度。分层、SVG 待开发对应适配后另验。测试时不混用其他 Agent 或手动生成 | 逐项记录是否有入口、是否成功提交、产物是否完整。PNG 检查真实透明像素；SVG 区分文字、路径和嵌入位图；深度检查遮挡与远近顺序 |
| 真网页，视频 | 单独批准视频预算后选最低够用的档位，预先核对费用。等待期间重启一次客户端 | 一次生成、可恢复追踪；比对时长、分辨率和账户扣款。无权使用的模型不替换。只在核对原任务后决定是否另开新任务 |

**维护优先级**：先用受控账号完成原始下载和断线恢复，再扩展多文件图层与视频工作流。每发现一种新界面，保留去除用户内容的最小测试页，先让回归测试复现失败，再更新适配器。若无法拿到可靠的结果标识和价格，保留手动完成路径比自动重复提交更好。

**0.1.0 本轮验证结果：** 44 项全通过（18 项真实 Chromium 环回合成网页），没有访问账号或消耗积分。相同模拟任务复用页面，P50 从 171.27 ms 降到 50.11 ms（冷启与复用各 20 次），只代表本地自动化开销。流程、P95 和限制见源码包的 `docs/VALIDATION.zh.md`。
