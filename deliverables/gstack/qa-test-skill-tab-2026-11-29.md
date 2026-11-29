# 「能力扩展 → 技能」Tab 真机 QA 测试报告

**日期**：2026-11-29
**场景**：QA 测试（真机 / 无 mock / 零代码改动）
**被测对象**：恩久桌面工作台 v0.2.1 — 能力扩展 → 技能 Tab
**参与成员**：质量门神（gstack-qa-lead）；主理人（编排、基线比对与清理复核）

---

## 📌 TL;DR（执行摘要）

- 整体结论：**🟡 有条件通过**。技能 Tab 的核心闭环（导入 / 创建 / 详情 / 停用 / 启用 / 卸载 / 导出 / 导出再导入 / 重启持久化 / 真实任务中生效）全部真机跑通，数据一致、无脏数据、无磁盘残留。
- 阻塞项数量：**0 个功能性阻塞**；1 个环境阻塞（远程技能市场无企业账号凭据，如实标注未伪造）。
- 缺陷总数：**14 条**（🔴 0 / 🟠 3 / 🟡 7 / 🟢 4）。
- 下一步：上线前必须修 **D-1（推荐技能被清空）、D-2（推荐零反馈）、D-3（错误提示泄漏内部信息）**。

---

## 🎯 核心结论卡片

| 项目 | 内容 |
|------|------|
| Go / No-Go | 🟡 条件 Go（修完 D-1/D-2/D-3 可 Go） |
| 严重度分布 | 🔴 0 / 🟠 3 / 🟡 7 / 🟢 4 |
| 关键行动项 | 8 条（P0 三项 + P1 五项） |
| 建议负责人 | 前端（renderer / capability-view）+ 能力目录（capability-state）各 1 人 |
| 远程市场 | 未验证（缺企业账号与测试后端），本地功能在其不可用时不降级 |

---

## 1. 各成员核心结论

### ✅ 质量门神（QA 测试与发布）

- **核心判断**：核心业务链路已经可用，且质量高于一般早期产品——导入含资源目录、导出再导入的内容一致性（name/description/tools/instructions 1547 字/resources 全等）、卸载后的 `.trash` 与 `.uninstalled` 标记清理、重启后安装与停用状态持久化，均实测符合预期。
- **最关键的验证**：对 D-1 做了正反双向对照——「先选专家+资料文件夹，再推荐技能」时 `run.skills=["skill-06f965cd@1"]`、事件链 `skill.available → tool.started load_skill → skill.loaded`、输出严格遵循技能规格；「先推荐技能，再选专家」时 `run.skills=[]`、`tool.failed · load_skill · 本轮未授权技能`。100% 稳定复现，**属顺序依赖的真实缺陷，不是模型波动**。
- **关键建议**：技能"推荐到任务"这条唯一交互出口存在两处断点（静默覆盖 + 无可见反馈），优先修；错误提示直接抛 IPC 原始异常，需统一走 `friendlyError`。

---

## 2. 综合审查发现（按严重度排序）

### 🟠 严重

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源 |
|---|--------|------|------|---------|------|------|
| D-1 | 🟠 | 功能 | `apps/desktop/renderer.tsx:1267`（selectExpert 覆盖 `setSkillsList(skillIdsFor(expert))`）+ `apps/desktop/capability-state.ts:66-83`（自定义专家 `skills` 为空数组，技能仅在 `skillRefs`） | 先「推荐到任务」再选择专家，已推荐技能被整体覆盖为空，`run.skills=[]`，模型报「本轮未授权技能」并退回手工处理 | 合并而非覆盖：`setSkillsList(prev => union(prev, skillIdsFor(expert)))`；或 capability-state 把 `skillRefs` 一并映射进 `skills` | 质量门神 |
| D-2 | 🟠 | 交互 | `apps/desktop/renderer.tsx:1941-1945`（`homeChips` 只保留 `key === "space"`）+ `renderer.tsx:1216-1233`（`usableSkill` 在 ask 模式过滤 read_text/list_materials 类技能） | 「推荐到任务」回到首页后输入框无任何技能 chip、无 toast；问一问模式还会被静默过滤，用户无法确认是否生效、也无法移除 | 渲染技能 chip（含 × 移除）；ask 模式被过滤时给出明确提示「请切到帮我做或选择资料文件夹」 | 质量门神 |
| D-3 | 🟠 | 体验/信息泄漏 | `apps/desktop/capability-view.tsx:402-405`（`showToast(cause.message)`） | 导入/导出失败直接抛原始异常，实测 toast 原文：`Error invoking remote method 'skillPackage': Error: 技能包格式不支持`、`SyntaxError: Unexpected token '#'...`、`ENOENT: no such file or directory, lstat 'D:\...\SKILL.md'` | 统一走 `friendlyError`，输出中文可执行提示，禁止暴露 IPC 前缀与本机绝对路径 | 质量门神 |

### 🟡 一般

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源 |
|---|--------|------|------|---------|------|------|
| D-4 | 🟡 | 可见性 | `capability-view.tsx:742-770` | 已停用技能在列表中无任何标识，与"从未安装"外观一致，仅 hover ＋ 才见 title「重新启用」 | 卡片渲染 `row.status`（已停用徽标/置灰） | 质量门神 |
| D-5 | 🟡 | 数据卫生 | `renderer.tsx:~1027`（`discardExpertCreation` 对技能草稿早退）+ `capability-view.tsx:680-690` | 技能草稿无法放弃/删除，一次失败的创建会永久留下「未命名技能」空草稿（重启仍在） | 草稿卡提供「放弃创建」；`isSkillDraft` 走 localSkills 的删除分支 | 质量门神 |
| D-6 | 🟡 | 交互 | `packages/agent-engine/index.ts:474`（110s 硬超时）+ `renderer.tsx:2586-2650` | 「补充信息」问题卡片与下方输入框抢答，用户按助手文案在下框作答时卡片不被作答，白等 110 秒并堆积「等待超时/步骤失败」，单轮耗时 2~4.5 分钟 | 卡片待处理时禁用输入框或把输入重定向为作答 | 质量门神 |
| D-7 | 🟡 | 一致性 | `packages/local-skills/index.ts:8`（id 随机、name 无唯一约束） | 同名技能共存时列表两条文字完全相同（仅凭「165 人/127 人使用」区分）；`load_skill` 按名称解析失败，模型 `find_skills` 兜底后加载了**正式版而非正在试运行的草稿**，试运行对象错位 | 名称加唯一后缀/显示版本与来源；load_skill 以 skill key 而非 name 解析 | 质量门神 |
| D-8 | 🟡 | 交互 | `capability-view.tsx:860-875` | 抽屉内卸载成功后抽屉不关闭，变成只剩标题与 × 的空白抽屉 | 卸载成功回调里 `setDetail(null)` | 质量门神 |
| D-9 | 🟡 | 文案 | `renderer.tsx:~1489` | 已聘用专家但未选择时报「请先创建或从市场安装专家」，误导 | 区分「未选择专家」与「没有专家」两类状态 | 质量门神 |
| D-10 | 🟡 | 显隐 | `renderer.tsx:2618-2629` | 无已聘用专家时「试运行」按钮仍渲染，点击才报「没有提供所需工具的已聘用专家」 | 按 `trialExpertChoices.length` 控制显隐或禁用并给前置说明 | 质量门神 |

### 🟢 轻微

| # | 严重度 | 问题 | 来源 |
|---|--------|------|------|
| D-11 | 🟢 | 远程市场仅提示「请先登录恩久账号」，无跳转入口；设置→连接 也无企业登录引导 | 质量门神 |
| D-12 | 🟢 | 无技能时市场按钮显示 `0`，空态文案用搜索口径「没有找到匹配的能力」，应为「暂无技能」 | 质量门神 |
| D-13 | 🟢 | 草稿卡写「继续创建后可试运行」，但试运行需先有已聘用专家，承诺与前置条件不符 | 质量门神 |
| D-14 | 🟢 | 空草稿列表显示「未命名技能」，磁盘 name 为空字符串（`capability-state.ts:158` 仅替换「未命名专家」），两处兜底口径不一 | 质量门神 |
| D-15 | 🟢 | **待确认**：默认模型别名为 `deepseek-flash`，在 `https://api.deepseek.com/anthropic` 上未跑通，改 `deepseek-chat` 后成功；默认值是否可用需产品确认 | 质量门神 |

---

## 3. 用例执行结果

| 编号 | 用例 | 结果 | 关键证据 |
|---|---|---|---|
| A1 | 入口渲染（副标题/搜索框/三按钮） | ✅ 通过 | 副标题「技能让工作台具备完成特定任务的专业知识。」；placeholder「搜索技能名称或用途」；按钮 `导入技能 / 导入目录 / ＋创建技能` |
| A2 | 市场/我的切换、计数、排序、筛选、搜索、分页 | ✅ 通过 | 计数 市场 13 / 我的 16（13 安装 + 3 草稿）自洽；13 条时 12 卡 +「加载更多 · 还有 1 个」，点击后按钮消失；「最热/最新」首位确实不同；搜索「周报」命中 1 条，无结果走空态 |
| A3 | 空状态 | ✅ 通过 | 市场空与「我的技能」空各有独立文案 + 创建入口 |
| A4 | 远程市场无登录表现 | 🟡 部分通过 | 面板「远程技能市场 / 安装后进入全局技能目录 / 请先登录恩久账号」；刷新无 console error；本地 12 卡与导入等功能**未降级** |
| B5 | 导入技能（.md）/ 导入目录（含 resources） | ✅ 通过 | frontmatter 的 name/description/allowed-tools 正确解析；目录导入 `resources:[{name:"fields.md",size:75}]` 一并入库 |
| B6 | 创建技能全链路（真实 LLM → 试运行 → 启用） | ✅ 通过（附条件） | 5 张「补充信息」+1 张「能力核对」全部真实作答；`skills:[{id:"skill-06f965cd@1",installed:true}]`；试运行 `run.trial=true` 跑完（受 D-6/D-10 影响体验） |
| B7 | 详情抽屉结构与按钮显隐 | ✅ 通过 | 4 个小节齐全；已安装/已停用的按钮组正确互换；工具中文化正确 |
| B8 | 停用 → 启用 → 卸载 | ✅ 通过 | toast 与状态正确流转；卸载弹「受影响依赖：专家：高校行政周报要点助手 / 确认卸载？」 |
| B9 | 导出 → 再导入 round-trip | ✅ 通过 | 6150B 包，`format:"enjiu-skill-1"`；再导入后 name/description/tools/instructions(1547 字)/resources **全等** |
| B10 | 非法输入 6 例 | 🟡 部分通过 | 6 例全部正确拒绝且**零脏数据**（草稿数不变），但提示文案不合格（见 D-3） |
| C11 | 推荐到任务 → 真实发消息 → 技能生效 | ✅ 通过（有前提） | 正确顺序下 `skill.loaded · 周报要点提炼 · v1` → `list_materials → read_text`，输出严格遵循规格；错误顺序 100% 失败（D-1） |
| D12 | 重启持久化 | ✅ 通过 | 二次启动后安装/停用状态与 3 个草稿全部保持 |
| D13 | 卸载后磁盘残留 | ✅ 通过 | `library/` `.trash/` 均空、`.uninstalled` 标记已删、草稿目录已删 |

---

## 4. 行动清单

| # | 行动 | 负责方 | 紧急度 | 期望完成 |
|---|------|--------|--------|---------|
| 1 | 修 D-1：`selectExpert` 改为合并技能列表；`capability-state` 把自定义专家 `skillRefs` 计入 `skills` | 前端 + 能力目录 | P0 | 上线前 |
| 2 | 修 D-2：首页 composer 渲染技能 chip（含移除）；ask 模式被过滤时给出明确引导 | 前端 | P0 | 上线前 |
| 3 | 修 D-3：`capability-view` 所有 `showToast(cause.message)` 走 `friendlyError`，屏蔽 IPC 前缀与绝对路径 | 前端 | P0 | 上线前 |
| 4 | 修 D-6：问题卡片 pending 时禁用/重定向输入框，压缩 110s 空等 | 引擎 + 前端 | P1 | 同批 |
| 5 | 修 D-5：技能草稿支持「放弃创建」并清理 `drafts/<id>` | 前端 + local-skills | P1 | 同批 |
| 6 | 修 D-4 / D-8：列表渲染「已停用」徽标；卸载成功关闭抽屉 | 前端 | P1 | 同批 |
| 7 | 修 D-7：`load_skill` 以 skill key 解析，试运行锁定草稿版本；列表展示版本/来源以区分同名 | 引擎 + 前端 | P1 | 同批 |
| 8 | 确认 D-15：默认模型别名 `deepseek-flash` 在官方 Anthropic 兼容端点是否可用 | 产品/引擎 | P2 | 下个迭代 |

---

## 5. 待完善 / 已知局限

**环境阻塞（无凭据，未伪造）**
1. 远程技能市场全部能力（列表 / 安装 / 卸载 / 管理员停用 / 审批 `approval_rules`）：走企业登录态 `connectorService.authenticatedJson('/skill-market')`，实测抛 `请先登录恩久账号`。需要企业账号 token + 可达测试后端。
2. 专家市场安装、企业知识库连接器：同因登录态阻塞。

**未覆盖（附原因）**
1. 「未安装」状态的技能详情抽屉：用户技能的"未安装"是瞬时态（卸载后直接消失），UI 不可达。
2. 专家随包技能（`source:"expert"`）在技能列表的展示：本轮创建的专家用 `skillRefs` 引用独立技能，未生成随包技能。
3. 技能资源类边界（单文件 >10MiB / 合计 >16MiB / >20 项 / 非法资源名）与目录导入的符号链接防护：仅覆盖顶层 24MiB 上限，为避免大量磁盘写入未构造。

**测试方法说明**
- 数据全部落在隔离 profile（`--user-data-dir`），未触碰真实用户数据目录；原生文件对话框用 PowerShell Win32 消息（EnumWindows → WM_SETTEXT → BM_CLICK）真实驱动，未 stub 任何对话框。
- 为跑通"试运行 / 推荐到任务"，额外用真实 LLM 创建并聘用了一个自定义专家「高校行政周报要点助手」——该数据随 profile 一并删除。

---

## 6. 清理核对清单（零残留验证）

| 项 | 结果 |
|---|---|
| Electron 进程 | `tasklist` 无 electron 残留 |
| 测试 profile `profile-main/`（6.0M）、bundles/（13 个技能包）、export/、fixtures/（含 25MiB 大文件）、workspace/、shots/、out/、baseline/ | 已删除 |
| 驱动脚本 34 个 `.mjs` + 3 个 `.ps1` | 已删除 |
| 主理人自身探查脚本 `check-launch.mjs` / `check-launch2.mjs` / `profile-smoke/` | 已删除，`.workbuddy/qa/` 目录已移除 |
| `test-results/` / `playwright-report/` | 仅保留测试前既有 `.last-run.json`（02:26，早于测试），无新增产物 |
| `%APPDATA%\enjiu-desktop` | 与测试前快照逐行 diff **完全一致**，未被写入 |
| `git status --porcelain` | 与基线**逐字一致**（58 项，均为用户既有未提交改动），未新增/修改受版本控制文件；仅重建了已 gitignore 的 `build/`。新增的只有本报告 `deliverables/gstack/qa-test-skill-tab-2026-11-29.md` |

---

## 7. 成员产出索引

- gstack-qa-lead（质量门神）：本轮唯一专业产出方，用例执行、缺陷定级、阻塞说明与清理核对均由其完成；本报告为其结论的汇编与核验（D-1/D-2/D-3 的代码位置已由主理人抽查复核，确认 `setSkillsList` 覆盖、`homeChips` 过滤、`showToast(cause.message)` 三处属实）。

---

> 本报告由软件工坊 AI 协作生成，关键决策请由工程负责人复核。
