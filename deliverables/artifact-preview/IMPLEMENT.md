# AI Coding 实施单 · 会话页右侧产物预览 P0 + P1

请在当前桌面端仓库直接实现下列改动并完成验证。先读 [修订方案](./PLAN.md)，打开 [9 种格式对照页](./compare.html)。以本实施单和修订方案为准。对照页的“上一版样稿”用于比较。Markdown 以 [最新左距样稿](./left-gap.png) 为准。Word、PDF、图片的样稿仅展示去除外层样式的效果，适宽还要按 P1 完成。

**交付目标**　新建聊天（ask）和新建任务（do）进入会话后，包括历史会话和后续轮次，使用同一套右侧预览。只优化应用提供的预览排版、额外外壳间距和默认适宽。九种格式分别验收。保留原文件内部排版、正常页间分隔和等比显示必然产生的剩余空间。

## 0　先确认范围

1. 执行 `git status --short`，记录已有变更并保留。先测当前效果，复用独立用户目录、本机登录夹具和示例产物，禁止使用真实用户文件做写入测试。
2. 核对 [正文链接](../../apps/desktop/task-turn.tsx#L866)、[产物卡片](../../apps/desktop/task-turn.tsx#L897) 和 [预览挂载点](../../apps/desktop/renderer.tsx#L6332)。保持同一 openArtifactPreview 入口、产物 ID、原版本打开行为和已有可预览条件，禁止按 ask / do 复制组件或分叉规则。
3. [ArtifactPreview](../../apps/desktop/artifact-preview.tsx#L17) 同时被首页和会话使用。建议在挂载点传入仅用于样式的 `conversationPreview={view === "session"}`，默认关闭。在会话实例的 aside 上标记 `data-preview-scope="conversation"`，并在格式已确认后标记 `data-preview-format`。用已有 format，缺失时只依据已加载文件名的扩展名兜底，大小写归一，jpg 归入 jpeg。未知类型保留现有查看器行为。格式判断仅决定展示，不改变读取、权限、导出按钮条件或文件类型识别。
4. 预计改动仅为 renderer.tsx 的实例标记、artifact-preview.tsx、预览专用局部样式及必要的适配函数、测试。保留 [共享 FileViewer](../../apps/desktop/file-viewer.tsx) 的默认选项。若需透传查看器句柄，保持可选、无默认行为变化。禁止修改 node_modules、构建产物、全局主题或依赖版本来解决此问题。

**不允许改变的内容**　任务和聊天状态、流式交接、IPC、文件字节读取与回退、存储、权限、下载、导出与原始内容。保持原来的按钮、菜单、快捷键、拖动范围、宽度记忆方式、关闭、滚动、选取、链接、缩放、翻页、旋转、放映和工作表切换。禁止改变左侧正文、输入框、交互卡片、头像、导航、标题栏及其他页面的既有样式。禁止修改通用 .task-prose、全局 .file-render 或 app-body 栅格。切勿为测试新增产品入口。

## P0　会话公共外壳与 Markdown

### P0.1　隔离预览样式

- 外层样式以 `.artifact-preview[data-preview-scope="conversation"]` 为根。保留当前 [列宽、分隔条和工具栏](../../apps/desktop/style.css#L10596)。不改 920px 窗口响应式规则、拖动计算或关闭逻辑。保留原工具栏高度、按钮尺寸和长文件名省略。统一文件名为微软雅黑优先 14px / 20px、600，导出按钮及加载、错误文字用 13px / 20px、400。保持导出中、禁用、错误、关闭及焦点状态。
- 当前查看器在开放的 Shadow DOM 内渲染。普通页面样式无法直接选中内部文档。保留隔离，通过预览实例自己的容器 ref 和查看器就绪回调获得该实例的 shadowRoot。将局部 CSS 作为独立样式表挂载到该根，可使用 adoptedStyleSheets，保留原有样式表。按格式限定内部选择器。不要遍历全页面或把内部规则当全局 CSS 引入。
- 只在该会话实例启用。处理懒加载、相同格式换文件、主题变化和 Shadow Root 重建。每个根只装一份。卸载或切换时移除自己创建的样式、监听器和待执行帧。异步回调核对当前 id 和根节点，避免旧文件回写。仅在确需等待根节点时使用局部、可释放的观察器。不要在每次流式更新时重新加载文档或重置阅读位置。
- 复用项目深浅色变量。在当前预览根上提供预览专用颜色与字体变量，不依赖兄弟节点 .session 上的局部变量。保持文档安全过滤、图表、语法高亮和锚点行为。

### P0.2　MD 间距与对齐

仅 Markdown 的正文左侧保留阅读间距。以预览面板内容盒宽度为准，≥ 440px 用 16px，< 440px 用 12px。保留原有 7px 拖动热区并包含在这段间距内，不再单独加一列。文件名、首标题、普通段落、表格与代码块左边缘对齐。上、右、下额外间距均为 0。列表层级缩进和段间距照常保留。

下面是外壳规则示意，使用当前实例的数据标记，实际选择器按项目结构核对。容器查询作用于子节点。

```css
.artifact-preview[data-preview-scope="conversation"][data-preview-format="md"] {
  container: conversation-md / inline-size;
  --preview-reading-start: 16px;
}
.artifact-preview[data-preview-scope="conversation"][data-preview-format="md"] > header {
  padding-inline-start: var(--preview-reading-start);
}
@container conversation-md (width < 440px) {
  .artifact-preview[data-preview-scope="conversation"][data-preview-format="md"]
    > :is(header, .artifact-preview-body) {
    --preview-reading-start: 12px;
  }
}
```

仅挂载到当前 Markdown 查看器 Shadow Root 的规则示意如下。不要把 16px 加在公共 .artifact-preview-body 上。

```css
.file-render .markdown-viewer {
  margin: 0;
  padding: 0;
  background: var(--panel);
  overflow: auto;
}
.file-render .markdown-viewer .markdown-body {
  box-sizing: border-box;
  display: flow-root;
  width: 100%;
  max-width: none;
  min-width: 0;
  min-height: 100%;
  margin: 0;
  padding: 0;
  padding-inline-start: var(--preview-reading-start, 16px);
  border: 0;
  border-radius: 0;
  box-shadow: none;
  background: var(--panel);
}
.file-render .markdown-body > :first-child { margin-block-start: 0; }
.file-render .markdown-body > :last-child { margin-block-end: 0; }
```

### P0.3　MD 字体和内容

以 [聊天与任务的正文标准](../../apps/desktop/task-turn.css#L454) 为参照。下表为默认缩放，保留查看器原有用户缩放能力。当前版本动态更新 --markdown-font-size，默认 16px，可按比例乘 0.875 得到 14px 并用相对单位实现标题层级。

| 元素 | 验收值 |
| --- | --- |
| 正文 | Microsoft YaHei、PingFang SC、Noto Sans CJK SC、sans-serif，14px / 20px，400，字距 0，浅色 #333333 |
| 文首主标题 | 首个内容块为 H1 或 H2 时用 18px / 23px、700。去除查看器自动添加的标题下划线和额外底部 padding，保留原文显式分隔线 |
| 章节标题 | H2 为 18px、600，H3 及以下 16px、600，行高 1.35。与前后块间距参照已有正文 |
| 段落与列表 | 连续普通段落、主标题至首段间距 20px。列表 14px / 24px、1.5em 缩进，浅色 #666666，保留嵌套和项目符号 |
| 表格、代码 | 表格 14px / 22px，代码用项目等宽字体 13px / 22px。超宽内容仅在对应块内横向滚动，保留空格、换行和代码缩进 |
| 深色模式 | 文字和背景使用 --ink、--muted、--panel、--line 等项目变量。检查链接、引用、表格、代码和粗体对比度 |

## P1　逐格式去掉额外空间并验证实际尺寸

九种格式按下表逐项实现和验收。MD 纳入同一回归矩阵，其他格式不可直接套用 Markdown 字体、段距和左距。

| 格式 | 本次实施要求 | 重点验收 |
| --- | --- | --- |
| MD | 按 P0，一层正文滚动区 | 12 / 16px 左距、末段可见、首字可选、导出 Word / PDF |
| DOCX | 去掉 .docx-wrapper 外围 24 / 14 / 40px 内边距、页外阴影和末页额外底距。保留原纸张、节、页边距及正常页间隔 | 适宽后整页不裁边，核对多页、页眉页脚、表格、图片和末页 |
| PDF | 去掉 .pdfViewer 外围 18 / 14 / 28px 等查看器内边距与额外底板。保留 PDF 自带工具栏、侧栏、页面和注释结构 | 适宽、翻页、旋转、选中文本、链接和批注命中正确，末页完整 |
| PPTX | 去掉 .pptx-viewer-shell 上下 24px、左右 20px 外围间距，按实际可用宽度等比布局 | 标准与宽屏幻灯片、多页分隔、末页、放映和退出正常 |
| XLSX | 主体已贴边。保持原表格绘制和单元格字体，只统一应用标题栏与状态提示 | 多工作表、冻结行列、大表滚动、合并单元格和底部标签 |
| CSV | 复用现有表格渲染器，不添加文档边距或修改解析参数 | 中文、带引号和逗号的字段、宽列、首末行可读 |
| PNG | 去掉 .image-stage 的 24px 内边距及图片外部阴影，保留透明信息 | 透明图、横图、缩放与旋转 |
| JPEG | 与 PNG 采用同一适配策略，兼容原有 jpg 文件名识别 | 竖图、方向信息、小图不强制放大 |
| WebP | 与其他图片共用适配策略，保持原解码行为 | 方图、透明图、缩放及切换后无残留 |

### P1.1　适宽的实施要点

本机安装的 @file-viewer/react-full 3.3.7 在部分渲染器中还会扣除默认边距。先核对实际版本。以下为依据本地接口提出的实现路径，需实测后验收，不能把调用成功当成视觉通过。

1. 优先用会话实例的 options.fit，或在容器有效、文件就绪后使用该实例句柄的 fitToView。DOCX、PDF 先尝试 `{ mode: "width", padding: 0, resize: "until-interaction" }`，图片使用 `{ mode: "scale-down", padding: 0, resize: "until-interaction" }`。只为需要适配的格式设置，保持原有手动缩放优先级，避免每次 React 渲染都重新适配。优先使用内置尺寸监听。若需要补充观察器，只观察预览视口，合并同帧回调并防止循环。
2. 用渲染视口的 clientWidth、clientHeight 测量，排除工具栏、已展开的导航、滚动条与真实页边框。避免重复扣除。对照实际页框、画布和图像的可见尺寸。DOCX 默认宽度曾扣 28px，图片默认宽高曾各扣 48px。不要把这些数值当作新的固定补偿量。
3. 图片在自动模式按旋转后自然尺寸计算 `min(1, 可用宽 / 图宽, 可用高 / 图高)`。以大横图、大竖图、方图、小图分别验证。允许一轴因等比居中产生空余。手动缩放、旋转及重置沿用既有交互。
4. PDF 的适宽计算还可能扣除 28px 和 18px 页边框。即使 padding 为 0，也必须检查剩余空档。如果默认适宽仍额外缩小，计算可用页内容宽度与当前页内容实际 CSS 宽度的比值，结合当前 scale 得到目标比例。使用公开的整页视图能力，优先在可用的 fit 参数范围内校正。若采用 getViewState / applyViewState，注意显式设置 scale 可能结束自动适宽。仅在自动适宽期间校正，保留当前页、阅读锚点、旋转、导航和用户操作。验证拖动、重置和再次手动缩放。不得单独缩放 canvas、文字层或批注层。
5. 以页面稳定且没有二次跳动为验收条件。不能用负边距、强制裁切、拉伸原图、改源文件、改导出排版、伪造缩放百分比或固定延时掩盖问题。如果某版查看器确实无法在保留交互的前提下精确适宽，保留其原有行为，标明格式、实际余量、已尝试路径和具体限制，单独列为未完成。

## 验收和交付

### 新增自动化覆盖

参考 [预览诊断样例](../../e2e/artifact-preview-analysis.spec.ts)、[响应式测试](../../e2e/conversation-responsive.spec.ts#L324) 与 [导出测试](../../e2e/markdown-export.spec.ts)。建议新增 `e2e/conversation-artifact-preview.spec.ts`。旧诊断脚本只有打印的地方应补成明确断言，不削弱原测试。

- 以独立测试数据构造 ask 和 do 的已保存产物，使用真实正文链接和卡片分别打开。九种格式在两个模式均有覆盖，至少逐项记录文件名、内容成功渲染、视口尺寸、内容尺寸、外围间距、是否溢出、关闭结果。不要通过给聊天新增生成工具或扩大文件访问权限造数据。
- 标准 1440 × 900、窄窗 1024 × 760、隐藏侧栏 900 × 700，另测预览面板内容宽度 439、440、441px，覆盖展开、折叠、拖宽、拖窄和两套主题。检查实际加载完成后的 Shadow DOM，不能只检查外层 aside。
- MD 对齐误差 ≤ 1 CSS px。文首与内容区顶部额外间距为 0，连续段落 20px。长文滚到底无额外尾垫。短文下方的剩余空间不算尾垫。相同示例在标准和窄窗口的段落可用宽度约为 588px 和 395px，仅作对照，不硬编码为固定宽度。
- Word、PDF、PPTX 与三种图片分别测量内容尺寸。适宽时核实额外扣除量，扣除实际 UI 占位、保留的文档边界和等比例约束后，剩余非预期空隙的目标为 0，允许像素取整。手动放大造成的局部滚动是正常交互。检查大表格、代码块、画布不会把整个会话撑宽。
- 连续换文件、深浅色切换、快速打开关闭、跨会话返回、长文件名、加载中、读取失败、Esc、导出中禁用、菜单和原版本入口均保持原行为。检查无重复样式表、残留监听器或旧文档闪回。
- 用相同数据和窗口尺寸做改前改后对照，检查左侧会话、原有预览列宽、输入框、主菜单、交互面板、首页、资料库、协作文件、广场没有被新样式污染。确认仅浏览预览没有写回文件或新增产物。

### 执行命令

在仓库根目录运行。新增用例采用其他文件名时同步调整命令。核对测试报告实际包含新增用例。

```powershell
npm run build
node node_modules/@playwright/test/cli.js test e2e/conversation-artifact-preview.spec.ts --workers=1
node node_modules/@playwright/test/cli.js test e2e/conversation-responsive.spec.ts e2e/conversation-typography.spec.ts e2e/conversation-interaction.spec.ts e2e/conversation-stream-handoff.spec.ts --workers=1
node node_modules/@playwright/test/cli.js test e2e/markdown-export.spec.ts e2e/document-reports.spec.ts e2e/task-references.spec.ts --workers=1
git diff --check
```

完成后提交本次改动文件清单、样式隔离方法、9 行格式验收表（分别列 ask / do）、改前改后截图及关键尺寸、实际执行的测试与失败原因。区分通过、未通过、未测。不要只给出“已优化”的概括结论。
