# 「能力扩展 → 连接器」Tab 真机 QA 测试报告

**日期**：2026-11-29
**场景**：QA 测试（真机 / 真实后端 / 无 mock / 零代码改动）
**被测对象**：恩久桌面工作台 v0.2.1 — 能力扩展 → 连接器 Tab（构建 11-29 16:37）
**参与成员**：质量门神（gstack-qa-lead）；主理人（环境搭建、基线比对与数据清理）

---

## 📌 TL;DR（执行摘要）

- 整体结论：**🟡 有条件通过**。登录/登出、连接器目录、市场「发布→安装→停用→启用→卸载」、重启持久化在真实后端 + 真实 MySQL 上全部跑通，本地落盘（`installed.json`、`packages/`、`vaults/`）一致无残留。
- 阻塞项：**1 个**（GitHub OAuth 全链路，后端未配置 GitHub App，非代码问题）。
- 缺陷总数：**15 条**（🔴 0 / 🟠 3 / 🟡 9 / 🟢 3）。
- 下一步：上线前必修 3 条 P1 —— api-key 连接器「连接」按钮完全失效、Tab 缺「自定义连接器」入口、安装/卸载不上报。

---

## 🎯 核心结论卡片

| 项目 | 内容 |
|------|------|
| Go / No-Go | 🟡 条件 Go（修完 3 条 P1 可 Go） |
| 严重度分布 | 🔴 0 / 🟠 3 / 🟡 9 / 🟢 3 |
| 关键行动项 | 8 条（P0/P1 四条 + P2 四条） |
| 建议负责人 | 前端（renderer / capability-view / connector-market-view）+ 主进程（main.ts 上报） |
| 测试深度 | 真实 Electron + 真实后端（同库第二实例）+ 真实发布的市场连接器；未 mock 任何响应 |

---

## 1. 各成员核心结论

### ✅ 质量门神（QA 测试与发布）

- **核心判断**：不带第三方 OAuth 的连接器链路是**端到端可用**的——用真实账号登录真实后端，通过 `POST /connector-market/publish` 发布了一个真实连接器包，再走 UI 完成安装、停用、启用、卸载，`installed.json` 与 `packages/` 目录状态逐步正确、卸载后无残留。这是本 Tab 最核心的能力，质量达标。
- **最刺眼的问题**：`api-key` 类型连接器的「连接」按钮用了 `window.prompt`，Electron 渲染进程不支持该 API，抛错后 Promise 未捕获 → **用户点下去毫无反应**（无对话框、无 toast、无错误）。而 api-key 恰恰是连接器市场里唯一不需要第三方 App 就能连通的认证方式。
- **一个容易漏掉的缺口**：连接器安装/卸载完全没有上报 `install-report`，市场安装量会永远是 0；对照专家市场 `main.ts:727/808`、技能市场 `main.ts:917/932` 都是有的。
- **关键建议**：P1 三条都在前端/主进程薄薄一层，改动面小、价值高，建议同批修完再发版。

---

## 2. 综合审查发现（按严重度排序）

### 🟠 严重（上线前必修）

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源 |
|---|--------|------|------|---------|------|------|
| 1 | 🟠 | 功能失效 | `apps/desktop/renderer.tsx:698` | api-key 连接器点「连接」→ `window.prompt("请输入连接器 API Key")` 在 Electron 渲染进程直接抛 `prompt() is not supported.`，异常未捕获，卡片仍「未连接」，用户零反馈 | 换成应用内输入对话框（`dialog` 组件或内联输入）；失败时给出 toast | 质量门神 |
| 2 | 🟠 | 功能缺失 | `capability-view.tsx:56`（`createLabels.连接器`）、`renderer.tsx:67`（`createPrompts.连接器`）均为死代码；`capability-view.tsx:511-513` 连接器分支只渲染「恩久账号」 | README:86 承诺「自定义连接器入口目前提供预填指令」，实际 Tab 头部与空态都没有该入口 | 补入口（预填指令），或改 README 口径 | 质量门神 |
| 3 | 🟠 | 数据上报 | `apps/desktop/main.ts:566-573` | 连接器安装/卸载未调用 `connectorMarketService.report`；实测 `connector_market_installs` 0 行、`items.install_count` 恒为 0 | 与专家/技能市场对齐，install/uninstall 后上报（失败可吞，参考 `main.ts:917` `.catch(() => undefined)`） | 质量门神 |

### 🟡 一般

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源 |
|---|--------|------|------|---------|------|------|
| 4 | 🟡 | 文案 | `connector-service.ts:45` | 所有 401 统一映射为「恩久登录已失效或账号密码有误，请重新登录」，登录表单里输错密码时丢掉了后端真实 detail「用户名或密码错误」 | 登录接口单独处理 401 文案，与「会话失效」区分 | 质量门神 |
| 5 | 🟡 | 交互 | `connector-view.tsx:22-33` | 表单错误不随输入清除：清空用户名触发 `required` 被拦后，上一条「请输入…以 /api/v1 结尾」仍挂着 | onChange 时 `setError("")` | 质量门神 |
| 6 | 🟡 | 空态 | `capability-view.tsx:340-347 / 843-858` | 未登录时页面中央大字「没有找到匹配的能力」，与右侧「请先登录恩久账号」语义冲突 | 未登录走专属空态（「登录后可查看连接器」+ 去登录） | 质量门神 |
| 7 | 🟡 | 详情抽屉 | `capability-view.tsx:1317-1333` | `available:false` 时抽屉 footer 按钮数为 0，只有一行无样式裸文本「后端尚未配置 GitHub App」，无禁用按钮、无引导 | 渲染禁用态按钮 + 原因说明 + 「联系管理员」引导 | 质量门神 |
| 8 | 🟡 | 硬编码 | `capability-view.tsx:1310` | 抽屉「可用操作」写死「查看仓库列表、读取选中的 README」，与 `connector.tools` 无关；接入非 GitHub 连接器会显示错误能力说明 | 由 `tools` 动态映射 | 质量门神 |
| 9 | 🟡 | 样式 | `connector-market-view.tsx:123` + `.cap-act` 宽度 | 市场卡「已安装」三字逐字竖排（已/安/装） | 给 `.cap-done` 加 `white-space:nowrap` 或调宽 | 质量门神 |
| 10 | 🟡 | 布局 | `connector-market-view.tsx:40-93` | 已安装卡片描述被三个按钮挤成「QA 真机测试用临时连…」截断 | 已安装卡单独布局（按钮换行/收进更多菜单） | 质量门神 |
| 11 | 🟡 | 隐私 | `apps/desktop/main.ts:230-234` | 登出后 `connector-account.enc` 不删除，只是写入加密的 `null`（349B 残留） | 登出时 `unlink` 该文件 | 质量门神 |
| 12 | 🟡 | 一致性 | `capability-view.tsx:336-339` | 市场区显示已安装卡片，但「我的连接器 0」、切过去是空态「还没有绑定连接器」 | 统一「已安装」与「我的连接器」的口径 | 质量门神 |

### 🟢 轻微

| # | 严重度 | 问题 | 来源 |
|---|--------|------|------|
| 13 | 🟢 | 「去登录」是 `<p>` 内小号纯文本链接，无按钮外观，可发现性差 | 质量门神 |
| 14 | 🟢 | 连接器 Tab 仍显示「排序 综合/最热/最新」与「全部/GitHub」筛选，单卡场景无意义（排序实际只是反序） | 质量门神 |
| 15 | 🟢 | 首页连接器选择器里 GitHub 行已 disabled，右侧按钮文案仍写「连接」，建议改「不可用」 | 质量门神 |

---

## 3. 用例执行结果

| # | 用例 | 结果 | 关键证据 |
|---|---|---|---|
| A1 | Tab 骨架（副标题/搜索/按钮） | 🟡 | 副标题与 placeholder 正确；头部按钮**只有「恩久账号」**，无「自定义连接器」 |
| A2 | 未登录市场文案 + 去登录 | ✅ | `连接器市场 / 刷新 / 请先登录恩久账号去登录`；点「去登录」→ 设置 `连接` 页 |
| A3 | 未登录空态 | 🟡 | 中央「没有找到匹配的能力」与「请先登录恩久账号」冲突 |
| A4 | 「自定义连接器」行为 | 🟠 | 入口根本不存在（死代码） |
| B5 | 地址校验 | ✅ | `http://` / 非 `/api/v1` 结尾均报「请输入恩久服务的 HTTPS API 地址（以 /api/v1 结尾）」 |
| B6 | 空用户名/空密码/超长 | 🟡 | `required` 拦截但不刷新错误文案；300 字符 →「请填写服务地址、用户名和密码」 |
| B7 | 错误密码 | 🟡 | 真实 401，但文案被统一覆盖（缺陷 4） |
| B8 | 地址不可达 | ✅ | `https://localhost:9443/api/v1` →「无法访问恩久连接器服务，请检查服务地址和网络」，764ms |
| B9 | 登录成功 | ✅ | 「当前账号 qa_conn_e2e · https://localhost:8443/api/v1」，按钮变「退出账号/重新登录或切换账号」，密码框清空，`connector-account.enc` 349B |
| B10 | 重复登录 / 切换账号 | ✅ | 同账号重登无异常 |
| C11 | 目录 GitHub 卡片 | 🟡 | 卡片不显示「不可用」与原因（仅抽屉内可见）；计数「连接器市场 1 / 我的连接器 0」 |
| C12 | 详情抽屉字段 | 🟡 | 无 undefined/null；含「不可用」「本校发布」、授权账号「未绑定」；但「可用操作」硬编码、footer 无按钮 |
| C13 | `available:false` 时按钮 | 🟡 | `detail-actions` 按钮数 0，无静默失败但也无解释 |
| C14 | 刷新目录 | ✅ | 正常重载 |
| D15 | 市场空态/刷新/config | ✅ | 「连接器市场暂无连接器」；`disabled:[] approval_rules:{}` 不报错 |
| D16 | 未登录 vs 已登录市场 | ✅ | 未登录仅错误+去登录；已登录出现条目与安装按钮 |
| E18 | 发布→安装→停用→启用→卸载 | ✅ | 安装后卡片 `QA 演示连接器 / v1.0.0 / 未连接 / [连接][停用][卸载]`，市场卡变「已安装 · v1.0.0」；停用 → `enabled:false`；启用恢复；卸载 confirm 文案正确 → `installed.json` `items:{}`、`packages/` 空 |
| E18-b | api-key「连接」 | 🟠 | `pageerror: prompt() is not supported.`，`dialogs=[]`、`toast=null`，卡片不变 |
| E20 | 任务侧连接器可选性 | ✅ | ＋→连接器面板两行均 `disabled`，分别标注「后端尚未配置 GitHub App」「已停用 · v1.0.0」 |
| F21 | 重启保持 | ✅ | 登录态、已安装连接器、停用状态全部保持 |
| F22 | 登出 | 🟡 | 账号/目录/市场正确清空，重启仍登出；但 `connector-account.enc` 未删除 |

---

## 4. 行动清单

| # | 行动 | 负责方 | 紧急度 | 期望完成 |
|---|------|--------|--------|---------|
| 1 | `renderer.tsx:698` 用应用内输入框替换 `window.prompt`，并补错误 toast | 前端 | P0 | 上线前 |
| 2 | 补「自定义连接器」入口（走 `createPrompts.连接器` 预填指令），或同步修正 README:86 | 前端 / 文档 | P0 | 上线前 |
| 3 | `main.ts:566-573` 补 `connectorMarketService.report`（install/uninstall），与专家/技能市场对齐 | 主进程 | P0 | 上线前 |
| 4 | 401 文案区分「密码错误」与「会话失效」；表单错误随输入清除 | 前端 | P1 | 同批 |
| 5 | 未登录专属空态；抽屉禁用态按钮 + 原因；「可用操作」改为由 `tools` 映射 | 前端 | P1 | 同批 |
| 6 | 登出 `unlink` 凭据文件；统一「已安装 / 我的连接器」口径 | 主进程 + 前端 | P2 | 下迭代 |
| 7 | 修「已安装」竖排与已安装卡片挤压（P2-6/P2-7） | 前端 | P2 | 下迭代 |
| 8 | 连接器 Tab 移除无意义的排序/分类筛选，或按实际连接器类型生成 | 前端 | P3 | 下迭代 |

---

## 5. 待完善 / 已知局限

**环境阻塞（非代码问题，需外部条件）**
1. **GitHub OAuth 全链路**：后端 `.env` 缺 `DESKTOP_GITHUB_CLIENT_ID` / `DESKTOP_GITHUB_CLIENT_SECRET` / `DESKTOP_GITHUB_CALLBACK_URL`，`availability()` 直接返回「后端尚未配置 GitHub App」，`/github/authorize` 走不通。因此无法验证：授权跳转与回跳、`ConnectorDocumentPicker`（添加文件 → GitHub 仓库选择）、`bindings/{id}/test`、`repositories`、`document`、`task-grants` → `calls`、任务内真实 `github_read_document` 调用。所需条件：真实 GitHub App + 公网可达 HTTPS 回调 + 试点仓库 + 上述三个环境变量。
2. **30 秒超时文案**：只验证了「不可达」快速失败（764ms），未构造「TCP 连上但 30s 不回包」的地址（需额外起监听进程），`连接器服务请求超时` 这条文案无真机证据。

**未覆盖**
- 重复安装 / 卸载不存在项：UI 已阻断（市场卡变纯文本「已安装」），无触发路径。
- 任务内真实跑一场带连接器工具的任务（无可用连接器工具）。
- 无障碍、多分辨率布局回归。

**必须知道的环境事实（影响复现）**
- 本机沙箱下按常规参数启动 Electron 会因 GPU 进程反复崩溃（`FATAL: GPU process isn't usable.` → `ERR_FAILED (-2)`）导致窗口不出现，**加 `--no-sandbox` 才稳定**。已用最小 Electron 应用复现，与本项目业务代码无关。
- 用户机器上正在跑的 `:8000` 后端是 **11-28 15:00 启动的旧进程**，不含今天 16:15 新增的 `/connector-market` 路由（实测 `GET /api/v1/connector-market` 404）。本次测试为不动用户进程，另起了同库的 `:8001` 实例承载当前代码。**用户侧若要自测连接器市场，需要重启自己那个 uvicorn。**

**测试方法说明（保证"真机、非 mock"）**
- 客户端强制 https（`connector-service.ts:22`），而本机后端是 http。为此起了一个**只做 TLS 终结的透明字节转发代理**（8443 → 8001），并生成临时 CA，用 `NODE_EXTRA_CA_CERTS` 让 Electron 主进程信任。代理不解析、不修改、不缓存任何请求与响应。
- 测试账号直接建在用户真实 MySQL（`users.id=6`，租户 1，仅为发布测试连接器临时置 `is_superuser=1`），测试后已删除。
- 市场连接器是通过后端真实 `POST /connector-market/publish` 发布到真实对象存储与数据库的，**不是 mock 列表**；测试后连对象存储里的 ZIP 一并删除。

---

## 6. 清理核对清单（零残留验证）

| 项 | 结果 |
|---|---|
| 真实数据库 | `connector_market_items` 1→0、`connector_market_versions` 1→0、`connector_market_installs` 0、`desktop_connector_bindings/attempts` 0、`connector_oauth_*` 0；`users` 6→5（删 `qa_conn_e2e`） |
| 对象存储 MinIO | 删除 `enjiu-knowledge/connector-market/1/qa-demo-connector/1.0.0.zip`（581B） |
| 临时后端实例 :8001 | 已终止，端口释放 |
| HTTPS 代理 :8443 | 已终止，端口释放 |
| 临时 CA / 服务器证书 / `proxy.py` / `san.ext` | `.workbuddy/qa-connector/` 整目录删除 |
| QA 的 profile / 测试包 / 截图 / 驱动脚本 | 由 QA 自行删除并核对，目录最终只剩主理人的证书与代理文件（随后一并删除） |
| Electron 进程 | `tasklist` 计数 0 |
| `%APPDATA%\enjiu-desktop` | 时间戳全部仍为 11-28，未被写入（全程 `--user-data-dir` 隔离） |
| 桌面端 `git status --porcelain` | 73 项，与本次测试前基线**逐字一致**（全部为用户既有改动 + 上一轮报告），无新增受控文件 |
| 后端仓库 | 仅读取；改动文件均为用户 16:14–16:20 自己的编辑，测试未写入 |

---

## 7. 成员产出索引

- gstack-qa-lead（质量门神）：本轮唯一专业产出方，用例执行、缺陷定级、证据采集与本地清理均由其完成。主理人已抽查三条 P1 的代码位置，确认属实：`renderer.tsx:698` 的 `window.prompt`、`createLabels/createPrompts.连接器` 无调用点、`main.ts:566-573` 缺 `report`。

---

> 本报告由软件工坊 AI 协作生成，关键决策请由工程负责人复核。
