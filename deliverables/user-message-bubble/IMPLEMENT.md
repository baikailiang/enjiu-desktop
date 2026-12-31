# 用户消息气泡文字优化实施单

请直接实施以下改动并验证。修改范围限于桌面端会话里用户发出的文字气泡，聊天（ask）与任务（do）使用同一套排版，含普通会话和使用已启用专家的会话。覆盖首轮、追问、生成中、已完成和打开历史记录。保留现有业务逻辑、交互和其他视觉样式。

## 一、最终规格

| 项目 | 当前 | 本次验收值 |
| --- | --- | --- |
| 字体 | 继承页面字体，Segoe UI 优先 | 复用回复正文的 `--reply-face`，微软雅黑优先 |
| 字号 / 行高 | 15px / 26px | **14px / 20px** |
| 字重 / 字间距 | 400 / normal | 400 / 0 |
| 浅色文字 | #1F2D3A | **#333333** |
| 上下内边距 | 各 11px | 各 14px，补偿行高差 |
| 左右内边距 | 各 16px | 保持各 16px |
| 浅色背景 / 边框 / 圆角 | #E8F1FB / 1px solid #D9E7F7 / 14px | 全部保持 |
| 深色文字 / 背景 / 边框 | #DBE6F5 / #1C2B4A / #2B4373 | 全部保持 |
| 单行气泡外高 | 50px | **50px**，含上下边框 |

蓝湖单行用户文案标注的行高为 17px。本次按已选定的方案采用与助手正文一致的 20px 行高，兼顾多行阅读。旧版 `deliverables/conversation-layout/IMPLEMENT.md` 中要求保留用户气泡 15px / 26px 的条目由本单更新，其他保护项继续有效。

单行原高度为 `26 + 11 × 2 + 1 × 2 = 50px`，调整后为 `20 + 14 × 2 + 1 × 2 = 50px`。多行按实际显示行数自然增高，两行 70px、三行 90px。无需设置高度、最小高度、溢出裁切或位移。字号变化可能使短消息的自适应宽度略有缩小，保持其右边界与当前内容列对齐。

## 二、实现步骤

### 1. 覆盖首发、追问和正式消息

检查 `apps/desktop/renderer.tsx` 中的 `PromptBubble`、`textSession`、`runMode` 和 `optimistic`。用户文字节点是 `.prompt-wrap > .prompt`。时间和复制按钮在同级的 `.prompt-meta` 内，不给外层容器设置字体或颜色。

- 正式轮次复用现有 `data-session-text` 和 `data-run-mode="ask" / "do"`。已完成任务可能没有 `data-text-kind`，不能只靠它选中任务。
- 已有会话的发送占位复用 `data-session-text` 下的 `data-pending-turn`。
- 首次发送时 `starting` 为真，会话快照可能尚未到达，此时没有 `data-session-text`。只在现有临时轮次的起始标签上追加一个样式标记，保留原有条件、子节点及属性。示例如下。

```tsx
<div
  className="turn"
  data-pending-turn
  data-starting-prompt={
    starting && (optimistic.mode === "ask" || optimistic.mode === "do") ? "" : undefined
  }
>
```

仅在原有 `optimistic && …` 分支中添加此属性。不要更改 `starting`、`textSession` 或 `runMode` 的定义，不要给临时轮次伪造正式状态、提前设置整个页面的 `data-session-text` 或新增状态、计时器、渲染分支。

### 2. 只覆盖用户文字节点

在 `apps/desktop/task-turn.css` 的回复排版变量附近加入以下局部规则。保留 `apps/desktop/style.css` 中现有 `.prompt`、`.prompt-wrap` 和主题规则。首发阶段变量可能尚未生效，所以设置相同的字体与颜色回退值。

```css
:where(
  .session.conversation[data-session-text] .turn:is([data-run-mode="ask"], [data-run-mode="do"], [data-pending-turn]),
  .session.conversation .turn[data-pending-turn][data-starting-prompt]
) > .prompt-wrap > .prompt {
  font-family: var(--reply-face, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: 0;
  padding-block: 14px;
}
:where(html:not([data-theme="dark"])) :where(
  .session.conversation[data-session-text] .turn:is([data-run-mode="ask"], [data-run-mode="do"], [data-pending-turn]),
  .session.conversation .turn[data-pending-turn][data-starting-prompt]
) > .prompt-wrap > .prompt {
  color: var(--reply-ink, #333333);
}
```

深色模式沿用现有文字颜色。保留 `white-space: pre-wrap`、`width: fit-content`、外层最大宽度 88%、内层最大宽度 100%、原有外边距和靠右布局。不要修改全局字体、`--lh-body`、`--reply-face` 或 `--reply-ink` 的定义，也不要使用 `!important`。

### 3. 保持其他行为与样式

- 原样显示和复制用户提交的纯文本，保留换行、连续空格及原有折行规则。不要接入 Markdown、清洗文本或改变发送内容。
- 保留时间、悬停与键盘聚焦、复制反馈、大纲定位高亮、附件、滚动和流式切换。保持助手回复、任务结果、输入框、人机交互卡片、产物预览与侧栏的现有样式。
- 不扩大到创建专家或技能、试运行、协作、定时执行等特殊页面，也不覆盖 `.in-page-request` 内单独的 `.prompt`。不改接口、数据、状态流转、事件处理和 DOM 层级。

## 三、验收与回归

在 `e2e/conversation-typography.spec.ts` 中找到 `askMetrics.prompt.font`，将用户气泡的两条旧断言从 15px、26px 更新为 14px、20px。保留字重、背景、圆角、复制和其他模块断言。补充共享的用户气泡检查，复用于聊天和任务，避免全局替换数字。

| 场景 | 验收方法 |
| --- | --- |
| 普通及专家聊天、任务 | 等待 `document.fonts.ready` 后读取用户文字的计算样式。首选字体为 Microsoft YaHei，字号 14px、行高 20px、字重 400、字距 0（浏览器可能返回 normal）。浅色文字为 `rgb(51, 51, 51)`。比较助手正文段落，不比较标题或代码块。 |
| 单行与多行 | 使用“你好”、两行及三行不自动折行的短句。测量 `.prompt-wrap > .prompt` 的 `getBoundingClientRect().height`，分别为 50、70、90 CSS px，误差不超过 1px。核对四边内距、背景、边框与圆角。不要测外层、包含附件的整轮或悬停工具栏。 |
| 首发与追问 | 用测试桩延迟会话快照，分别检查首发占位、追问占位、正式记录、生成中、完成和重新打开后。对相同文案和可用宽度，字号、行高、换行位置和气泡高度保持一致。不得靠业务代码延时。 |
| 混排和窄窗口 | 输入“你好，请检查 2026 年计划和 Word 文档。”及包含连续空格、换行的长句。缩窄窗口、打开右侧预览，核对自然换行、右对齐、无新增横向滚动或遮挡，复制结果与原消息一致。 |
| 深色与其他样式 | 切换深色，核对原有三种颜色、边框粗细、圆角及单行高度。检查悬停时间和复制、专家身份、助手正文、输入框、任务结果和特殊页面无意外变化。 |

在仓库根目录执行以下命令。

```powershell
npm run build
node node_modules/@playwright/test/cli.js test e2e/conversation-typography.spec.ts e2e/conversation-responsive.spec.ts e2e/conversation-stream-handoff.spec.ts e2e/conversation-interaction.spec.ts --workers=1
```

交付时列出改动文件、聊天和任务的实际样式及一至三行高度、首发到正式消息的验证结果、构建与回归结果。若有未验证项或已有失败，说明原因，保留无关断言和用户已有改动。
