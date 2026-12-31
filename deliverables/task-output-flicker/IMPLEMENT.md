# AI Coding 实施单｜聊天和任务的流式正文连续显示

请在当前桌面端工程中直接实施 P0 和 P1，运行测试并报告结果。先看 [复现记录](./README.md) 和 [逐帧数据](./trace.json)。本文件是本次范围和验收依据。开始前用 `git status` 核对已有修改，保留工作区中其他人的成果。以函数和事件定位最新代码。

## 目标与边界

新建任务和新建聊天输入“你好”，以及已有会话继续发送时，从首个可见正文到正常完成，文字始终可见。允许从半句直接补齐到完整答案。对于同一步的同一份正文，每一帧只显示一份。模型流结束、正文事件写入、任务完成是三个时点，页面不能提前宣告任务完成。

- 两个入口共用一套交接逻辑。只改显示所需的数据传递、渲染和测试。保持原模型请求、流式节奏、工具执行、审批、追问、重试、停止、任务状态机和存储语义。保持未读、复制、时间、滚动跟随、专家身份、交互停靠与回执、产物与预览行为。
- 保持现有 DOM 布局、类名和样式。禁止改 CSS、主题变量、字体、间距、宽度、气泡、输入框、Markdown 规则。避免改 key 强制重挂载、固定高度、动画遮挡、等待固定毫秒数、关闭流式、忽略所有空串或强制滚动。
- 保持 SQLite 表结构、写入次数、字段内容、事件顺序、事务边界、刷新定时器和性能统计不变。无需改服务端或其他仓库。收尾耗时只记录，数据库性能改造单独评估。

## P0　同一次更新完成正文交接

### 1．区分成功写入和真实清理

检查 [forwardAssistantText](../../packages/dsh-tools/plugin.ts#L19) 和 [引擎 assistant/message](../../packages/agent-engine/index.ts#L3396)。

- 当 end 的 `outcome.kind === "committed"` 且 `outcome.eventType === "assistant/message"` 时，取消该次待发定时器、释放 attempt，由引擎统一交接。避免插件抢先 `send("")`。保留其他结束类型的原清理语义、80 ms 合并节奏、长度限制和旧帧过滤。保留引擎的 revision、turn、step、settledStep 校验。
- 在引擎处理消息时保留现有 `hadLiveText` 判断、工具分支及模板失败过滤。原本应写入的 `message.delta` 或 `message.progress` 仍只写一次。写入成功后，将本次已写入的消息随流结束通知一起发送。正常成功路径不单独发送提前清空通知。传入该消息的完整正文，解决最后一次 80 ms 合并尚未发出的情况。
- 无可展示正文、纯工具、模板屏蔽、失败、取消、放弃或重试时继续原有清理和错误处理。不得把被屏蔽文字、失败尝试的半句或上一轮内容作为终稿。引擎内部的临时状态仍正常释放。

### 2．沿用现有通知通道

- 在 [Store.log / Store.emit](../../packages/agent-engine/store.ts#L479) 复用本次 INSERT 的 `lastInsertRowid`、原始时间和写入参数取得真实 Entry。可让内部方法返回该元数据并保留原来的 changed 调用。检查已有调用者和回调返回类型，避免改变外部接口行为。禁止新增写入、推测序号或查询全表最大值。
- 在 [contracts](../../packages/contracts/index.ts#L794)、引擎 liveText 回调、[main](../../apps/desktop/main.ts#L827) 和 [preload](../../apps/desktop/preload.ts#L304) 同步类型。复用 `task:live-text`，保持旧字段兼容。建议载荷如下。

```ts
type TaskLiveTextUpdate = {
  session: string
  runId: string
  text: string
  committed?: Entry & { type: "message.delta" | "message.progress" }
}
```

只对确实发生过流式输出且成功写入的可展示消息附带 committed。仅传该条正文事件所需字段。不得把工具参数或其他记录带入通知。保留没有 liveText 回调时的刷新能力。

### 3．给聊天和任务共用的展示层增加交接规则

在 [renderer.tsx 的订阅](../../apps/desktop/renderer.tsx#L2276)、[快照刷新](../../apps/desktop/renderer.tsx#L723) 和 [TaskTurn 入口](../../apps/desktop/renderer.tsx#L5491) 处理。建议抽出可单测的纯函数，用同一个状态更新管理流式覆盖值与已写入但还未同步到快照的正文。先判断 committed，再判断 text 是否为空。

| 收到的数据 | 同一次渲染需要完成的动作 |
| --- | --- |
| 非空 text | 更新匹配会话、运行和当前步骤的流式内容。旧步迟到消息不得覆盖新步。 |
| 空 text 且有合法 committed | 校验 session、runId、entry.run、seq 和事件类型。将已写入正文放进临时显示集合，同步撤销对应的流式覆盖。防止旧快照中的 run.liveText 再次露出。 |
| 空 text 且没有 committed | 沿用真正的清理语义，清掉对应尝试的草稿。已经写入的进度仍然保留。 |
| 收到刷新快照 | 用同一运行的 seq 去重，正式事件优先。已被快照确认的临时记录不再参与渲染，随后释放。快照先到或通知重复到达也只显示一次。 |
| 完成、失败、停止、切换会话或卸载 | 终态以现有正式数据为准，清理无效临时状态。按会话和运行隔离，避免回到历史会话时出现旧字。不要误清后台仍在运行的其他会话。 |

- 临时记录按 `session + runId` 隔离，按 `seq` 有序合并。允许上一条进度等待同步时，新一步继续流式输出。防止旧步骤的结束通知清掉新一步的文字，复用当前步次校验，必要时透传已有步次标识。禁止按文字相同、全局最新事件或单个全局缓存去重。
- 仅在传入 TaskTurn 的正文展示数据中合并。保持 `data.events`、`eventCache.current.after`、正式 `eventsByRun` 和业务选择器原样，避免跳过尚未同步的工具及交互事件。确认 `setInPageDraft` 仍沿用原有面板行为。不要用第二次 useEffect 再把已清空的正文补回来。

### 4．保持同一段正文的排版稳定

在 [TaskTurn](../../apps/desktop/task-turn.tsx#L729) 使用现有 [projectTurn](../../apps/desktop/task-timeline.ts#L101) 结果派生展示数据，不改其业务分类或持久化内容。

1. 仍在运行、没有更新的流式文字、没有正式终稿，且末尾为本步待交接的 `message.delta` 时，复用原 `[data-live-answer]` 的 ReplyMarkdown 显示它。即使快照已经包含该事件但状态仍为 running，也保持这个位置，直到正式终稿接管。确认该条后面没有新的工具、交互、产物或新步骤。
2. 当前由流式区域承载的那条 delta 在进度列表里跳过一次，只影响渲染。真正的 `message.progress`、已转为进度的旧 delta 和后续卡片继续按原有顺序展示。普通进度块有额外外边距，短回复借用它会造成 52 → 68 → 52 px 的跳动。
3. 正式终稿出现时直接使用原来的 `turn.final`、`.turn-result`、Markdown、链接、复制和未读逻辑。终稿允许与流式文本不同，以实际结果为准。不要用临时文字覆盖最终结果或导致重复展示。

## P1　验证连续显示与交互兼容性

先用当前构建复现，再用修改后的构建执行同一批检查。保留 [现有稳定性测试](../../e2e/conversation-responsive.spec.ts#L534)。建议新增 `e2e/conversation-stream-handoff.spec.ts`，参考 [check.mjs](./check.mjs) 的本地模型、独立用户目录与逐帧采样。该脚本只覆盖短任务，新增用例必须同时覆盖 ask 和 do。

| 需要验证的场景 | 通过条件 |
| --- | --- |
| 聊天和任务，首轮及同会话继续发送，完整短句及快速收尾 | 首个可见字到终稿稳定期间每个动画帧均有该条正文。固定短句无重复、无回退、终稿正确。上一轮的文字不能用来满足断言。 |
| 正文事件先到、快照先到、重复通知、先收到 running 快照再收到 completed | 仅在测试中模拟 0、300、1000 ms 的状态同步延迟。逐帧确认无需靠定时等待。丢失流式阶段的用例应报未覆盖。 |
| 相同单行短文、长 Markdown、用户手动上滚 | 单行同内容的正文顶部和回复区高度变化均 ≤ 1 px。长文保留原有换行、缩进、列表、链接及上滚位置。正常增加内容可自然增高。 |
| 多步工具、人工确认、产物、专家回复 | 进度与终稿各自只出现一次，原有停靠、确认、回执、产物操作和专家显示规则不变。逐条检查当前回复，不能因上一段进度还在就判定通过。 |
| 停止、失败、重试、模板屏蔽、纯工具、无流式回复 | 原状态、提示与操作保持一致，无伪造成功、残留草稿或泄露被屏蔽文本。 |
| 多会话并发、切换后返回、重新打开历史 | 内容不会串到其他会话。正式事件与原有持久化结果一致，无丢失、重复写入或跳过事件。 |

在仓库根目录执行。最后一条命令包含本次新增的测试文件，请核对测试输出中确实列出了该用例。

```powershell
npm run build
node --import tsx deliverables/task-output-flicker/check.mjs
node --import tsx --test --test-concurrency=1 tests/task-timeline.test.ts tests/ask-runtime.test.ts
node node_modules/@playwright/test/cli.js test e2e/conversation-stream-handoff.spec.ts e2e/conversation-responsive.spec.ts e2e/conversation-typography.spec.ts e2e/conversation-interaction.spec.ts --workers=1
```

提交结果时列出本次改动文件、通知时序、聊天与任务各自的修复前后数据、实际执行的命令和未覆盖项。短任务脚本两轮均应满足 `blank=0`、`duplicate=0`、`regression=0`、`moved=false`、`finalOK=true`。复核 diff，说明如何确保原有业务、交互和样式保持不变。不得只凭终稿截图、编译成功或两个端点位置一致宣布完成。
