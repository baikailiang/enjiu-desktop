# Steplume

Electron 主进程直接加载 TypeScript 引擎，官方 DSH SDK 通过 stdio 管理本机子进程。开发环境使用 Windows x64、Node 24 和 npm。

## Windows x64 预览版

直接运行 `release/portable/Steplume.exe`，或使用 `release/Steplume-Setup-x64.exe` 安装。便携版需要保留整个目录。安装包旁的 .sha256 文件可核对下载内容。本次构建使用 Electron 43.0.0 及 DSH 0.2.2-rc.2。两个版本需要配套升级验证，DSH 原生模块会校验 Electron 的具体运行时版本。

首次使用时，点击「在浏览器登录」。在网页完成登录后，点击「打开 Steplume」返回工作台。登录后可在左下角用户菜单的「设置 → 连接」填写模型 API Key。本版本面向内部试用，当前按 `update.config.json` 的配置跳过发行签名。

### 桌面网页登录部署

- 后端执行 `alembic upgrade head` 应用 `0116_desktop_sessions`，通过现有 API 网关开放 `/api/v1/desktop-auth/*`。
- 部署 Web 前端的 `/desktop/login` 页面。生成桌面发行包前，把 `STEPLUME_LOGIN_WEB_URL` 配置为该页面的 HTTPS 地址。若桌面 API 走独立地址，设置 `STEPLUME_LOGIN_API_URL`（以 `/api/v1` 结尾）。省略 API 地址时，使用网页登录域名下的 `/api/v1`。升级已有部署时沿用原桌面端的 API 地址，确保继续识别已有账号的数据归属。
- 开发态默认使用 `http://127.0.0.1:4000/desktop/login` 和 `http://127.0.0.1:8000/api/v1`。开发态也可通过上述环境变量接入测试环境。
- 登录回跳使用 `steplume://auth/callback`。Windows 和 macOS 安装版需要保存构建配置里的 `steplume` 协议关联。退出登录后在用户菜单重新登录，可切换账号。

自动更新只支持 electron-builder 生成的安装版。本项目的更新目录为 `https://www.longrace.cn/mind/download`，安装包固定下载名为 `Steplume-Setup-x64.exe`。便携版不会自动更新，请重新下载安装包覆盖安装。

## 多学校桌面配置与独立更新

- 桌面端启动时读取并验签学校配置：
  - Windows 机器级基础配置：`C:\ProgramData\Steplume\school-config.json`
  - macOS 机器级基础配置：`/Library/Application Support/Steplume/school-config.json`
  - 用户级刷新缓存：`%LOCALAPPDATA%\Steplume\school-config.cache.json` / `~/Library/Application Support/Steplume/school-config.cache.json`
- 配置只填写 `serviceBaseUrl`，桌面端自动推导 `/desktop/login`、`/api/v1`，更新地址默认为 `/steplume/updates`
- 登录页显示“登录 {schoolName}”；配置缺失或验签失败时显示配置错误，不提供地址输入，并可在应用内点击“重新读取配置”重新验签
- 登录流程区分打开浏览器/等待登录/确认登录结果；回调不匹配保留等待并提示，过期或取消会清理登录请求并回到登录页
- 启动、聚焦及定时向学校后端 `/api/v1/desktop-auth/config` 拉取更高版本签名配置，写入用户级缓存（不需要管理员权限）
- 自动更新只检查学校配置的 `updateUrl` + 平台/架构目录，不回退统一更新源；更新不覆盖学校配置
- 开发模式仍可用 `STEPLUME_LOGIN_WEB_URL` / `STEPLUME_LOGIN_API_URL` 兜底；可用 `STEPLUME_SCHOOL_CONFIG_PATH` 指向测试配置
- 学校配置验签公钥必须显式提供：构建时注入 `STEPLUME_SCHOOL_CONFIG_PUBLIC_KEY`，本地联调也可设置同名环境变量；未配置时验签直接报错，客户端不再内置任何开发公钥
- 测试环境如需让学校服务地址使用内网 IP 的 http，构建时注入 `STEPLUME_ALLOW_INSECURE_HTTP=1`（仅放行 10/172.16-31/192.168/127 段与 `.local`，公网仍强制 HTTPS，生产不要设置）

打包脚本：

```powershell
# 通用应用本体（各构建一次）
npm run build
node scripts/package.mjs                 # Windows 核心安装包
node scripts/package-mac.mjs             # macOS 核心 dmg/zip（需 macOS + 签名/公证环境）

# 学校分发（不重新编译应用）
node scripts/school-distribution.mjs wrapper --config school-config.json --core release/Steplume-Setup-x64.exe --out dist-school
node scripts/school-distribution.mjs pkg --config school-config.json --app release-mac/mac/Steplume.app --version 0.2.3 --arch arm64 --out dist-school
node scripts/school-distribution.mjs update-bundle --platform windows --arch x64 --core-dir release --out school-updates
```

## 自动更新与发布

安装版启动、从休眠恢复或窗口重新获得焦点时检查更新，运行期间约每小时检查一次。发现新版本后在后台下载；下载完成并通过 SHA-512 校验（配置发布者时还校验签名）后，侧栏显示“新版本 v0.3.0 · 重启并更新”，用户可选择重启更新或任务完成后更新。退出应用不会自动安装，已下载的安装包保留到下次启动。

发布配置在 `update.config.json`，也可用同名环境变量覆盖以便测试：

| 配置 | 说明 |
|---|---|
| `url` | 固定 HTTPS 更新根地址，当前为 `https://www.longrace.cn/mind/download`，客户端读取同目录下的 `latest.yml`。 |
| `feed` | 可选 SSE 地址。收到 `event: release` 后只触发一次版本检查，不执行消息中的任何其他内容。留空时依靠客户端定时检查。 |
| `channel` | 更新渠道，默认 `latest`，需与清单文件名一致。 |
| `publisher` | 预期的 Windows 签名发布者名称，可填多个。配置后安装包签名不符会拒绝安装。 |
| `requireSignature` | 为 `false` 时允许未签名内部试用包；后续启用正式签名时改为 `true`。 |

发布步骤：

1. 在 `package.json` 提升版本，并可选添加 `release-notes/<版本>.md` 作为更新说明。
2. 当前内部试用保持 `requireSignature: false`。启用正式签名时，填写 `publisher`，用代码签名证书设置 `CSC_LINK` 和 `CSC_KEY_PASSWORD`，并将 `requireSignature` 改为 `true`。
3. 运行 `npm run release:win`。脚本会构建、生成 `Steplume-Setup-x64.exe`、`latest.yml` 和 `.blockmap`，并通过 `verify-release` 检查版本、哈希、清单与更新地址。可用 `STEPLUME_OUTPUT_DIR` 指定构建输出目录，默认 `release`。
4. 先上传安装包与 `.blockmap` 到 `https://www.longrace.cn/mind/download/`，确认可下载；再上传同目录的 `latest.yml`，使用短缓存或每次重新验证。
5. 可选广播发布事件。SSE 数据格式为 `event: release`、`data: {"version":"0.3.0","channel":"latest"}`。也可设置 `STEPLUME_RELEASE_WEBHOOK`（可带 `STEPLUME_RELEASE_TOKEN`）让发布脚本通知后端广播。

由于安装包固定使用 `Steplume-Setup-x64.exe`，每次发布都会覆盖同名文件。发布时必须同时更新 `latest.yml`，并让安装包按版本更新内容；建议对安装包和 `.blockmap` 设置 `no-cache` 或版本查询参数，避免 CDN 继续返回旧文件。每个新版都必须提升 `package.json` 版本；相同版本不会触发更新。

对象存储需支持 HTTP Range 请求以启用差分下载；差分失败时客户端自动回退到完整安装包。`latest.yml` 需要作为文本内容可读取，不能被服务器重写成站点 HTML 页面。

客户端安装前会重新核对下载文件的 SHA-512；配置了 `publisher` 时再用 Windows Authenticode 校验发布者。网络、磁盘、签名或校验失败都会保留当前版本，并在更新入口说明原因和重试方式。更新日志写入桌面用户数据目录的 `updater.log`。

上线验收：在普通 Windows 用户账户下从当前安装版升级到过渡版，再发布一个测试新版；分别验证在线推送、离线补查、任务中延期更新、下载中断重试、点击一次后自动打开新版，并确认原工作区、历史会话、加密设置和一次真实 DSH 工具调用均正常。桌面界面、Electron、智能体引擎和 DSH 原生模块作为一套版本发布。

## 助手和报价审核

新会话必须选择已聘用的自建专家或专家市场安装的专家；应用不再内置专家。专家版本的提示词、建议工具、任务时长和工具调用次数随专家保存；实际工具由全局工具目录和本轮环境决定，不再按专家裁剪。产品主进程与 DSH 执行端仍会检查本轮全局工具清单。

报价审核时打开存放两份 .xlsx 的工作区，选择助手和企业知识库，提交“对比这两份报价的金额和交期，引用采购规则原文并导出 Word”。审核助手按登录用户访问各选定库可见的成功导入文档，调用分块关键词搜索并通过分块编号再次读取原文；最多返回 8 条匹配，检索超时为 60 秒。Word 报告的审批预览和导出内容均包含本次读取的规则、文件名、文档与分块编号。未选知识库时报告标明需人工核实。单个工作簿上限 8 MiB，请使用 .xlsx，不执行公式计算或宏。

## 旧版网页助手与登录查询（开发记录）

网页助手通过本地 Playwright MCP 子进程驱动可见的 Microsoft Edge，完成已授权网站的登录和只读查询。桌面端从安装目录启动组件，不依赖用户安装 Node.js，也不在首次使用时执行 npx 下载；运行前需要安装 Edge。

任务流程：`web_open` 展示目标网站源并等待用户确认；需要登录时弹出本地凭据窗口，窗口显示凭据实际接收地址；登录和查询复用本次任务创建的浏览器上下文；任务完成、取消或超时后自动关闭本次浏览器。遇到短信、扫码或单点登录时，用户直接在浏览器完成，再在应用内点击继续。密码不进入聊天、模型工具参数、DSH 会话、SQLite、日志或截图；登录期间不读取页面快照，登录后只返回过滤后的可见文本和来源页面。不同任务使用独立浏览器上下文，不影响用户自己打开的 Edge。

本地演示门户：

```powershell
npm run mock
```

账号 `demo / demo-pass-123`；需要短信验证的账号 `mfa / mfa-pass-123`（2.5 秒后模拟验证完成）。在网页助手会话提交“打开该地址，登录后查询待审核报价数量”，确认网站并在凭据窗口填写账号。

网页工具仅授予网页助手：`web_open`、`web_read`、`web_click`、`web_type`、`web_login`、`web_wait_for_user`、`web_close`。第一版只开放只读查询所需能力，不提供任意 JavaScript、Cookie、网络转储或浏览器配置工具。

验收状态：本地模拟站点的正常登录查询、人工验证、密码错误、取消和关闭回收已通过自动测试；Windows 安装包已验证包含浏览器组件并能从安装目录启动 Edge。真实目标网站与测试账号尚未提供，真实站点与真实模型链路待验收。

## 能力扩展首轮改造状态

基线日期：2026-11-25。原型目录 `D:/工作原型/工作台-能力扩展` 只读，本轮未修改。

| 原型文件 | SHA-256 |
|---|---|
| 工作台.html | `1d45423cd233b60aff1081a7b9af3d517cad19b47689165db27a407ff0e2dc22` |
| 原型资源/workspace.js | `0e54edb34aa05cfbf0cb00f00b21f871daf890367c57cafcdd7d58e8c621740b` |
| 原型资源/workspace.css | `3fab2442266ecac5ec278fdb6d00f154c4a07c8b96f296ebb5d41b62a63cf8df` |
| 产品设计说明书.md | `714bd4a6057fe08a242a932232fb33580b7336f491be8ff6657232c5c4b96150` |
| 核心接口.openapi.json | `3e7dd32ee1d63fb5916440ef921dc8d7d5cd7b5bc90d989c026bb9bacade509a` |
| 校本专家模板库.json | `daa02847f3ac06324a81d7f71f8e35d648f290365b836194c611ffabeb08dd8d` |

首轮实现：

- 桌面外壳改为“新建任务 / 能力扩展”，首页支持问一问与帮我做；切换模式保留未发送内容。
- 问一问在没有资料文件夹时使用内部问答空间和不带文件工具的执行上下文；实测可以完成纯问答。
- 能力目录提供专家、技能、连接器三个市场，支持搜索、市场/我的、综合/最热/最新、分类筛选、每次 12 项加载和右侧详情抽屉。
- 不再内置专家和内置技能；专家只来自“创建专家”或专家市场安装。新任务必须先选择已聘用的自建/市场专家。
- 创建专家、创建技能均从问一问预填开始，发送后在普通会话中完成草稿、试运行、确认和版本派生。
- 能力目录展示自建/市场专家、连接器、专家随包技能及本地安装的独立技能。

| 项目 | 状态 | 证据或边界 |
|---|---|---|
| 双模式、草稿保留、首页/目录往返 | 实测通过 | Electron 交互脚本与截图 `screenshots/01-home.png`、`13-real-expert-task.png`、`10-narrow-home.png` |
| 纯问答不授予文件权限 | 实测通过 | `tests/ask-runtime.test.ts`，无工作区文件、无工具调用 |
| 资料/技能句内 token、专家单选、连接器默认关闭 | 实测通过 | `apps/desktop/composer.tsx`、交互脚本 |
| 市场搜索、我的 | 实测通过 | 交互脚本；排序/筛选已实现；正式数据不足一页时分页不出现 |
| 界面提交专家与能力到引擎 | 实测通过 | 实测会话使用自建专家，运行记录带 mode、skills、connectors |
| 三类详情抽屉、Esc 关闭、空状态 | 实测通过 | `screenshots/03-expert-drawer.png`、`04-skill-drawer.png`、`05-connector-drawer.png` |
| 自建/市场专家聘用状态持久化 | 实测通过 | `tests/capabilities.test.ts`，重开状态文件后仍生效 |
| 技能 allowed-tools、连接器、文件权限收窄全局工具 | 实测通过 | `tests/capabilities.test.ts`、`tests/web-runtime.test.ts` |
| 创建技能/连接器意图只预填问一问 | 实测通过 | 交互脚本检查 prompt 与专家状态；`14-create-skill-intent.png`、`15-create-connector-intent.png` |
| 对话创建专家、卡片修改、草稿重启恢复 | 实测通过 | Electron + 真实 `deepseek-flash`：创建、直接改名、对话补全、关闭重开草稿仍在 |
| 自定义专家启用、重启后可选中 | 实测通过 | 启用后 `experts` 新增 custom 项，三次重启仍在我的专家；`tests/custom-experts.test.ts` |
| 自定义专家携带 Skill 与 Word 模板真实执行 | 实测通过 | 真实模型读取固定 XLSX，调用 `create_word_report` 使用 `report-template.docx`，产物含模板标题与字段 |
| 版本派生与旧版本追溯 | 实测通过 | `tests/custom-experts.test.ts`：v1 指令与技能保留，编辑后启用 v2 |
| 报价审核两份 Excel → 审批 → Word（引擎） | 实测通过 | `tests/quotation.test.ts` |
| 自建专家经桌面 UI 到真实模型 | 实测通过 | 自定义专家链路；内置专家已移除 |
| 网页工具本地凭据窗口与只读查询 | 实测通过 | `tests/web.test.ts`、`tests/web-runtime.test.ts`；工具可由自建专家按需授权 |
| 窄窗口与 125% 布局 | 已截图检查 | `screenshots/11-narrow-directory.png`、`12-scale125-directory.png` |
| 构建、测试、smoke | 通过 | `npm run build`、43 项测试、`npm run smoke` |

## 本地专家创建与版本

“能力扩展 → 创建专家”返回新建任务，在“问一问”输入框预填创建指令。用户也可以直接输入“帮我创建一个采购审核专家”。发送后，在普通会话中补充和修改需求，可从侧栏“最近”继续。模型通过 `expert_draft_patch` 提交结构化修改，主进程按修订号校验。用户输入“确认启用”后，应用保存并注册专家，并在同一会话显示结果。

创建助手追问时可在会话中给出可点击的选项，也支持自由输入。保存前会逐项展示能力核对与开工条件。部分需求暂不支持时，用户确认仅保存可行部分后才写入草稿。启用仍需用户单独确认。

## 本地技能

“能力扩展 → 技能 → 创建技能”只预填任务输入框。发送后在普通会话中补充、修改、试运行，输入“确认安装”后才加入“我的技能”。导入可选择 `SKILL.md`、带平级 `resources/` 目录的技能文件夹，或 Steplume 导出的 `.skill.json` 包。导入生成草稿，检查后再安装。样例见 `samples/skills/quote-delivery.skill.json`。

任务里点选的工作方法会在本轮开始时加载。在专家创建会话中可说“引用报价交期核对 v1，设为必用”或“设为按需”。每个专家版本保存精确的技能版本。技能停用只写状态标记并保留正文、资源和版本；卸载会实际删除受管技能包。旧会话保留技能名称和版本记录，但停用或卸载后不能再加载。按需技能先显示简述，通过桌面 DSH 工具桥读取正文和授权资源。任务记录区分可用和已加载技能。

- 草稿保存在 `userData/experts/drafts/<专家ID>/`，启用版本保存在 `userData/experts/library/<专家ID>/versions/vN/`。
- 专家包结构为 `manifest.json`、`agent.md`、`skills/<技能ID>/SKILL.md` 和 `resources/`；资源只允许专家版本内的相对路径。
- 自定义专家可以引用已注册工具，无需修改内置配置或重新打包。最终工具权限由全局工具目录、本轮技能 allowed-tools、文件授权、连接器和审批共同决定；专家里的工具列表只作建议，不构成限制。
- 随包 Skill 提供工作步骤，不新增权限；内置专家和内置技能已移除，任务必须使用自建或市场专家。Skill 文本或专家提示词都不能绕过全局工具清单与审批。
- Word 模板支持 `.docx` 文字和 `title`、`date`、`content` 占位符（模板中使用双花括号），导出会重新排版，不保留原模板样式。
- 创建完成后点击「确认启用」生成 v1。可从「我的专家」查看详情并开工。解聘只取消激活，不删除专家包；重新聘用复用原 ID、版本和资源。已有会话继续使用绑定的专家版本，运行记录保存专家版本、技能版本、草稿修订号和试运行标识。
- 样例包见 `samples/experts/quote-audit/`，验收记录见 `docs/expert-builder-acceptance.md`。

试运行使用与正式任务相同的工具权限和审批，结果带“试运行 / 草稿 rN”标识；草稿修改后旧试运行会标记为旧草稿。当前范围为桌面端本地单专家，不含校级后端、远程市场、团队专家和子智能体调度。

首轮未包含：项目与资料库完整编辑、知识广场、定时工作、站内消息、学校管理、真实校方连接器和多人实时协作。技能/连接器只展示已接通状态和任务级选用，不提供模拟安装或“测试连接成功”。

## 开发与启动

```powershell
npm ci
npm run build
npm test
npm run probe
npm run smoke
npm run mock
npm start
npm run dev
npm run dist:win
npm run release:win
```

`npm run dev` 会启动 esbuild 监听：桌面界面和样式改动自动刷新窗口，主进程、预加载和工具改动自动重启 Electron。类型检查请单独运行 `npm run typecheck`。

长期记忆默认开启，已有的关闭选择会保留。在「设置 → 记忆」可以查看个人与项目记忆、编辑偏好、停用条目和清空当前账号的自动记忆。自动记忆使用本机 MemoryCore 保存和召回，抽取使用设置里的兼容模型。开发热重载时可先运行 `npm run memorycore:prepare` 准备运行组件；`npm start` 和 Windows 打包会自动准备。

在左下角用户信息 → “设置 → 连接”中填写 DeepSeek API Key，打开含 UTF-8 Markdown 或文本材料的文件夹，再输入任务。例如“读取两份报价，对比交期，生成 Markdown 报告”。任务详情可批准保存，之后点击“另存 Markdown 报告”。模型推理使用云 API，读取的资料会进入模型上下文。

Steplume 账号通过启动页在浏览器登录，桌面端使用系统凭据加密保存会话。第三方 OAuth 授权及凭据由 Steplume 后端处理。

## 引擎与迁移

| Python 参考行为 | TypeScript 入口与当前范围 |
|---|---|
| scheduler、sessions、interaction、storage、events | packages/agent-engine/index.ts、store.ts。单活动任务，SQLite 会话、审批及事件回放 |
| runtimes/dsh 的 patch、adapter、translate | adapter.ts、index.ts。受限 sdk-minimal profile，每轮独立进程，续聊恢复原会话 |
| plugins/tool-bridge、tools_builtin | packages/dsh-tools 与 agent-engine/broker.ts、files.ts。工具清单、命名管道、材料读取与报告生成 |
| 企业任务知识检索 | packages/enterprise-connectors/knowledge.ts。用户身份与选库过滤 |
| 网页登录与只读查询 | agent-engine/web.ts、packages/web-assistant 与 apps/desktop/web-prompts.ts。Playwright MCP 子进程、凭据窗口、任务级浏览器回收 |
| Web 平台任务接口 | apps/desktop/main.ts 与 preload.ts。桌面 IPC |
| 其余 Office 能力、团队、定时、技能市场、分布式调度 | 后续迁移 |

新增本地工具时在 catalog.ts 定义参数，在宿主引擎中实现权限和执行逻辑，再添加测试。发布前验收真实模型和企业权限、干净机安装、升级、卸载与签名。


## OAuth 连接器

首个连接器为 GitHub App。它提供获准访问的仓库列表及用户选中的 README 版本，按只读权限调用。进入工作台后，从「能力扩展 → 连接器」完成第三方授权。任务可从加号选择 GitHub 仓库工具，也可通过「添加文件 → GitHub」引用 README。旧企业令牌和网页代登录连接器已经下线。

部署时在 Steplume 后端配置 `DESKTOP_GITHUB_CLIENT_ID`、`DESKTOP_GITHUB_CLIENT_SECRET` 与 `DESKTOP_GITHUB_CALLBACK_URL`，执行数据库迁移 `0093_desktop_connector_revocation`。回调地址使用公开可达的 HTTPS 地址，例如 `https://api.example.com/api/v1/desktop-connectors/github/callback`。管理面与运行面分开部署时，目录和调用请求路由到管理面，OAuth 回调路由到运行面。网关回调访问日志省略查询字符串。GitHub App 使用 Contents Read-only 和 Metadata Read-only，启用可过期用户令牌，并安装到试点仓库。

解绑会先取消待处理 OAuth 并持久化 `revoking` 状态，再调用 GitHub 撤销；远端确认成功后才清除绑定、账号和加密凭据。超时或失败时保留原绑定和凭据并进入 `revoke_failed`，界面显示“重试解绑”。迟到的 OAuth 回调不能恢复已解绑连接，旧解绑操作也不能清除后来建立的新绑定。

`DESKTOP_GITHUB_DISABLED_TENANTS` 可填用逗号分隔的租户 ID。GitHub 应用密钥与第三方令牌留在后端。使用真实账号验收授权、读取所选 README、断开后再次调用被拒绝。生命周期验收记录见 `docs/lifecycle-acceptance.md`。

## 定时工作

从左栏进入「定时工作」。支持手动新建、一句话识别后确认，或从模板库预填；计划可绑定已聘用的专家、技能、本地资料文件夹和已授权的 GitHub 连接器。执行使用本机的模型设置和任务引擎，按北京时间触发。工作日按周一至周五计算，每学期规则按表单中填写的实际开学日期计算。

有启用计划时，关闭窗口会隐藏至 Windows 系统托盘；可从托盘菜单重新打开或完整退出。电脑关机、休眠或应用退出期间无法运行，恢复后对仍有效的计划最多补跑一次。暂停后启用从下一个时间点运行。失败重试新增记录，确认后归档的报告可以从结果会话导出。删除计划保留执行记录及已确认产出。


## 知识广场

登录桌面端后，从左侧进入「知识广场」。可按课程知识和工作经验浏览，也可搜索课程、标题、标签与分享人。支持关注分享人、收藏、从我的知识库发布或取消分享。文件沿用知识库导入流程，处理完成后可浏览解析正文。桌面内支持常见图片和 MP4 / WebM 的原始媒体预览，其他文件可查看解析文本或下载原件。预览和下载上限为 32 MB，单次从桌面添加的文件上限为 20 MB。

「引用到工作」把所选文件或知识简介带入新任务。后端按当前账号、组织、文件权限和版本校验引用，每次读取前再次检查。取消分享保留原知识库和文件。桌面使用同一套 Steplume 账号与数据，后端部署时应用 Alembic 迁移 0092_desktop_plaza。
