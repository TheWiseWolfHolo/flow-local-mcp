# Flow UI 绑定手册

这里的“绑定”是你为一个明确项目配置的 DOM 定位字串，并非稳定的 Google API。配置由本地所有者维护，不允许 Agent 传选择器、替换页面、运行 JS 或选择任意本机文件。先过只读 `doctor`；遇到模式不明、费用不可读、待登录、选择器歧义就停。

## 最小绑定

| 键 | 目标 |
|---|---|
| `kind.image` / `kind.edit` / `kind.video` | **选中**的标准编辑器模式标记，例如在真实元素上核实了 `[role=radio][aria-checked=true]` 后，再用限定到具体模式的唯一选择器。只要匹配两个模式就停 |
| `kindControls` 可选 | 经过核实的 tab 或 radio 控件；没有它时由人工提前选好模式。此版不打开复杂设置菜单。实验深度使用 `edit` 绑定 |
| `prompt` | 标准编辑器内唯一可见的 textarea、text input 或 contenteditable，不是隐藏输入、占位文本或 Flow Agent 框 |
| `submit` | 同一编辑器的唯一明确的生成按钮。不能指向自动选模的 Flow Agent，也不能放宽为页面所有按钮 |
| `model`、`aspectRatio`、`resolution`、`durationSeconds` | 当前选项本身的唯一可见标签，或可按显示标签匹配的原生 select。自定义菜单需用户预选。model 必须明确传入 |
| `credits` | 当前提交**总报价**，必须能明确解析为单个非负整数。如只能看到余额、单秒价或官网表格，则此版本不能自动提交 |
| `outputCount` | 已选输出数的可见标签，只允许 x1。不把按钮数量、浏览器标签数量误当作结果数量 |
| `gallery` / `cards` | 唯一目标结果区；`cards` 相对 `gallery`，只匹配任务结果卡片，不匹配普通上传、素材、帮助或分享 |
| `galleryReady` | 结果区内（或结果区本身）的唯一可见就绪状态。必须能证明历史结果已经加载；不能用容器存在、永久为真或一帧没变化冒充。虚拟列表未加载的旧卡也可能误判；无法建立完整基线就停 |
| `cardIdAttribute` | 卡片的稳定 ID DOM 属性，默认 `data-id`；不拼序号或使用 prompt 作为 ID |
| `stateAttribute` / `states` | 卡片状态属性，默认 `data-state`；允许映射当前页面的确切值到 pending/running/completed/failed 四态 |
| `cardPrompt` | 相对卡片选择未截断的确切提示词回显。程序只比较摘要，不把回显或 HTML 返回给 Agent |
| `fileInput` / `references` 可选 | 唯一文件输入和已应用、已就绪的引用缩略图。本版不处理需要点素材库再确认的多步上传 |
| `download` 可选 | 相对卡片的唯一**最终**下载链接，必须是同源 `a[download][href]`（含同源 blob），并匹配浏览器下载事件及媒体类型。重定向、跨域资源或自定义多级菜单不支持。不用分享链接或普通导航链接 |
| `login` / `challenge` / `rateLimit` / `busy` 可选 | 真实同源可见指示。后 3 项用于阻断，不用于绕过。账号站、明显密码界面与部分验证界面还有独立检查 |

## 现实中如何选

1. 先用普通专用浏览器打开一个空白 Flow 项目，在 DevTools 的 Elements/Accessibility 找控件，勿把完整 DOM、登录态或个人素材发给助手。用浏览器开发工具只核对指定 CSS 是否匹配且可见。可把不含用户数据的选中控件标签、属性与匹配数量单独记下来。
2. 关注标准模式与 Agent 模式的区别。[公开前端观察](https://github.com/ffroliva/gflow-cli/blob/956097e4bacdd943416d9d411b844eabf8d1fc2b/tests/api/transports/test_migrated_composer.py#L1-L30)曾记录 `flow-prompt-box [contenteditable=true]` 和 `arrow_forward` 图标。这些是**核对线索**，不是经过此程序实测的 Google 选择器包。页面不显示稳定的报价或卡片回显时，应留在人工模式。
3. 先用非敏感图像、空白项目、x1、0 积分，独占观察从开始到出现卡片。固定一个测试提示词和规范，分别记录 UI 版本（能看到才记）、浏览器版本、时间、是否真实扣点与下载大小；不要截图显示帐号、余额明细或其他作品。
4. 设好每种工作流的独立验证。参考图选错、重试后卡片重复、输入选项在提交前变化、模板返回多个文件、路径指向默认浏览器、页面重定向，都是停止信号。不同模式不得共用宽泛配置求“能点”。

要验证“页面更新不会点错”，请把复现简化为本地 HTML（仅保留属性和必要控件），纳入测试。Playwright 是受约束的 UI 驱动，不是网页说明书；Google 更新界面后不保证这份绑定继续有效。
