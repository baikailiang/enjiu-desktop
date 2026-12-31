# 新建任务 · 右上角机器人替换实施单

请按本单更新桌面端「新建任务」默认页的机器人。只替换本地 PNG，调整普通尺寸下 1px 的露出高度，并同步相关的布局测试。保留业务逻辑、交互和其他页面样式。

## 设计与素材

蓝湖项目内有两张同名画板。采用[无菜单遮挡的「01 · 新建任务 · 默认」版本 2](https://lanhuapp.com/web/#/item/project/detailDetach?pid=6e15cd78-8adf-4097-b791-d117c2e52f0b&image_id=b13bee73-4348-4447-8cb2-b53054f308ce&tid=1059f285-3984-4a28-83d3-cd4f0e6e6396&project_id=6e15cd78-8adf-4097-b791-d117c2e52f0b&fromEditor=true&type=image)。图层名为 `图片_Jli-0202 2`，对应蓝湖「代码」视图的 `image_2`。[蓝湖导出原图](https://lanhu-oss-2537-2.lanhuapp.com/FigmaDDSSlicePNG635bb48de16575942f5b539d9664105a.png) 已按原始字节保存，实施时直接用随附文件，应用运行时不访问蓝湖。

| 原项目素材备份 | 版本 2 · 待替换素材 |
| --- | --- |
| ![旧机器人](task-hero-before.png) | ![新机器人](task-hero.png) |

新旧均为 120 × 160 的透明 PNG。新图右侧耳罩、脸颊和胸前的粉紫、蓝色线条及暖色光点已包含在 PNG 中。保留整张图，不裁脚、不移除透明像素、不加滤镜、发光、动画或白底。下半身由原输入卡遮挡。

## 标注与定位

蓝湖 Web @1x 画板为 1440 × 900。机器人图层左上角为 (1085, 207)，尺寸 120 × 160，不透明度 100%。白色输入框左上角为 (454, 332)，尺寸 790 × 144。以下标注均相对输入框外缘。

| 测量项 | 项目当前普通尺寸 | 版本 2 目标 |
| --- | ---: | ---: |
| 图层宽 × 高 | 120 × 160 | 120 × 160 |
| 距输入框右边缘 | 39px | 39px |
| 输入框顶边以上 | 124px | 125px |
| 输入框遮住的高度 | 36px | 35px |

右边距为 `(454 + 790) − (1085 + 120) = 39`，向上露出 `332 − 207 = 125`，下方遮挡 `160 − 125 = 35`。桌面端侧栏宽度会变化，不写死画板坐标，不移动输入框或整组内容来适配图片。

## 实施步骤

1. 检查目标文件当前哈希。原图备份见 `deliverables/new-task-hero-v2/task-hero-before.png`，旧版 SHA-256 为 `7cc28e55f9160aec68f6a662695cfa5447cdff6d78f82bad5ce729a6fde89034`。如发现后续已换过图，先比较差异，保护用户后来做的修改。若已是下列新版，跳过复制。
2. 将 `deliverables/new-task-hero-v2/task-hero.png` 原样复制到 `apps/desktop/assets/task-hero.png`。新版为 32,347 字节，SHA-256 为 `3c977f2400636f20509a25631de1df751e2feb56d995b7ba87ba408502269e9b`。验证目标文件确实随代码交付，尤其检查未跟踪文件。不要只编辑 `build/task-hero.png`。
3. 在 `apps/desktop/style.css` 的 `.do-entry:has(> .entry-core > .task-hero + .task-composer-stage)` 内，仅把普通尺寸的 `--task-art-rise: 124px` 改为 `125px`。保留 `--task-art-width: 120px`、`--task-art-right: 39px`。容器宽度 ≤615px 或窗口高度 ≤640px 时沿用项目现有的 90 × 120、右距 12px、露出 93px，属于桌面适配值。保留草稿条或请求卡插入时的独立布局。
4. 沿用 `apps/desktop/renderer.tsx` 中 `mode === "do" && !entryIntent` 分支、`.task-composer-stage` 下的 `.task-hero-art` 和相对路径 `./task-hero.png`。保留空 alt、不可拖拽、`pointer-events: none`、图片层级 0 和输入卡层级 1。`scripts/build-config.mjs` 的 `copyStatic()` 已按原名复制，不改打包配置。无需接入蓝湖整页代码。
5. 保留标题、分类、任务输入区、工具、分组栏、示例及上下居中的布局规则。不要让图显示到新建聊天、会话页或其他入口中。

## 验证

- 在 `e2e/new-task-lanhu.spec.ts` 中将普通尺寸的 `metrics.art` 预期改为 `[120, 160, 39, 125, 35]`，响应式测试普通尺寸分支改为 `[120, 39, 125, 79]`。若输入卡顶边为 332，`metrics.whitespace` 的顶部测量包含图片，预期由 208 改成 207，底部 188 保留。不要改变整体页面内边距来抵消 1px。保留小窗分支、其他测量与既有容差。
- 两版图片尺寸相同。务必额外核对源图、构建产物和本单提供的新图哈希一致，并检查截图中出现新版面部至胸前的彩色光纹。单独检查 `naturalWidth` 或尺寸无法证明换图成功。
- 在项目根目录执行以下命令。若本地已运行旧实例，重启预览后再检查资源。

```powershell
npm run build
Get-FileHash -Algorithm SHA256 -LiteralPath 'deliverables/new-task-hero-v2/task-hero.png','apps/desktop/assets/task-hero.png','build/task-hero.png'
node node_modules/@playwright/test/cli.js test e2e/new-task-lanhu.spec.ts e2e/new-task-layout.spec.ts --workers=1
```

- 对比 1440 × 900、1220 × 820、1024 × 768、800 × 560 的画面，覆盖侧栏收起与展开、90% 和 125% 缩放、深浅色、输入多行和添加附件。确认图像清晰且无白底，分类和光标无阻挡，示例间距不变，新建聊天无机器人。验收以输入卡为参照，误差不超过 1 CSS px。
- 交付修改文件、换图前后截图、实测露出和遮挡、哈希及构建和测试结果。无需提交本地临时构建产物。
