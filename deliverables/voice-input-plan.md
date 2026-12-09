# 输入框语音输入（Voice Input）优化方案

> 目标：在「新建聊天 / 新建任务」的输入框右侧（发送按钮左边）增加麦克风按钮，点击后说话，语音转成文字填进输入框。
> 本文只做方案，不改任何代码。

---

## 一、结论先行

**推荐路线：浏览器录音（MediaRecorder）+ 主进程代理 + 云端 ASR（优先复用 Steplume 后端，其次 OpenAI 兼容 whisper）+ 文本回填 contentEditable。**

三条必须提前知道的硬约束：

1. **不能用 Web Speech API。** Chromium 的 `SpeechRecognition` 依赖 Google 语音服务的私有 key，Electron 里不可用（`webkitSpeechRecognition` 存在但直接报 `network` 错误）。所以必须走「录音 → 转写」。
2. **现在的麦克风权限是被全局拒绝的。** `apps/desktop/main.ts:325` 是 `setPermissionRequestHandler((_w, _p, cb) => cb(false))`，所有权限一律拒绝。不加白名单，`getUserMedia` 必然失败且不会弹系统授权框。
3. **仓库里没有 ffmpeg。** 别指望本地转码成 16k wav，要么直接上传 opus，要么用 AudioWorklet 采 PCM。

---

## 二、现状盘点（基于代码）

| 关注点 | 现状 | 位置 |
| --- | --- | --- |
| 输入框 | `contentEditable` 的 `TokenInput`，靠 `value + version` 全量 `rebuild()`，不是 textarea | `apps/desktop/composer.tsx:22` |
| 布局 | `TaskComposer` 分 ask / do 两套：ask 是 `.askmain`（＋ / 输入 / 发送），do 是 `.dotools`（＋ / 审批 / 控件 / 发送） | `apps/desktop/composer.tsx:131` |
| 挂载点 | `taskComposer()` 组装 plus、send、approval、controls | `apps/desktop/renderer.tsx:2890-2951` |
| 版本号机制 | `composerVersion` 自增触发重建，已有 14 处调用 | `renderer.tsx:380` |
| 图标 | `EntryIcon` 只有 7 个名字：plus / arrow / search / file / folder / archive / chat | `renderer.tsx:144-185` |
| 麦克风权限 | 全部拒绝，无 `setPermissionCheckHandler` | `main.ts:325` |
| 后端通道 | `connectorService.authenticatedJson / authenticatedUpload`（Bearer + `/api/v1`），媒体解析走 `/desktop-media/{id}` 异步轮询 | `apps/desktop/connector-service.ts:81-96`、`task-media-service.ts` |
| 安全策略 | `sensitiveData` 有 off / ask / block 三档；审计可查询导出 | `packages/agent-engine/security-policy.ts:126`、`security-policy-view.tsx` |
| ASR | 全仓无任何语音/转写相关实现 | — |

---

## 三、技术路线对比

| 方案 | 延迟 | 隐私 | 包体积 | 开发量 | 致命问题 |
| --- | --- | --- | --- | --- | --- |
| **A. Steplume 后端 ASR**（新增 `/desktop-speech`） | 中（1~3s） | 音频出本机，但走自家服务 | 0 | 前端小 + 服务端中 | 依赖服务端排期；未开通时 404 |
| **B. 第三方 OpenAI 兼容 whisper**（用户自备 key） | 中（1~3s） | 音频到第三方 | 0 | 前端中（要加配置页） | 国产 provider 大多不支持 `/audio/transcriptions`，用户配置成本高 |
| **C. 本地离线 ASR**（whisper.cpp / sherpa-onnx / Vosk） | 快（200~800ms） | 完全不出本机 | +150~500MB | 大（原生依赖、模型分发、asarUnpack） | 打包与签名复杂度高，首次加载慢 |
| **D. Web Speech API / 系统语音输入** | — | — | — | — | Electron 不可用；Win+H 无法被应用接管 |

**推荐组合：A 为默认，B 作为「自定义服务」兜底，C 作为后续可选插件。**
理由：A 与现有账号体系、媒体解析链路、错误文案完全一致，用户零配置；B 保证服务端没排期时也能先上；C 留给内网/隐私敏感客户。

---

## 四、交互设计

### 状态机

```
idle ──点击──> requesting(权限) ──允许──> recording ──停止──> transcribing ──成功──> idle(文本已插入)
                    │                        │                     │
                    └──拒绝──> error          └──取消──> idle        └──失败──> error(可重试)
```

### 关键交互

- **触发方式**：默认「点击开始 / 点击结束」；设置里可切「按住说话」（松手即停）。避开空格键，防止和输入冲突。
- **录音中**：按钮变红 + 呼吸脉冲；右侧出现计时 `00:12`；输入框 placeholder 变成「正在聆听…」。
- **波形**：`AnalyserNode` 取 RMS，渲染 5 根柱状（纯 CSS，不引库）。
- **取消**：Esc，或鼠标上滑 40px 松手（移动端习惯），或再点一次按钮（配置项决定点击是「结束」还是「取消」）。
- **自动结束**：连续静音 3s 自动停（可关）；硬上限 120s。
- **转写中**：按钮转 spinner，**输入框仍可编辑**，不阻塞。
- **结果**：插入到**当前光标处**（无光标则末尾），自动补一个空格；末尾追加时自动去重标点。
- **失败文案**（要可操作，不要只说失败）：
  - 未授权 → 「需要麦克风权限」+ 按钮「打开系统设置」（`ms-settings:privacy-microphone`）
  - 未登录 → 「请先登录 Steplume 账号」+ 跳转连接设置
  - 服务未开通（404）→ 「语音转写服务尚未开通，请联系管理员」+ 切到自定义服务
  - 网络失败 → 「网络异常，已保留录音」+ 「重试」
  - 太短/无声 → 「没有听到声音，请靠近麦克风再说一次」

### 视觉规范（对齐现有 `.send` / `.plusbtn`）

- 尺寸 34×34 圆形，透明底 + 1px `#e3e4e8` 描边，图标 18px，`stroke-width: 1.7`（与 `EntryIcon` 一致）。
- 与发送按钮的层级：发送是实心黑（主操作），麦克风是线框（次操作），间距 6px（沿用 `.askmain` 的 gap）。
- 录音态：底色 `#e5484d`，图标白色，外圈 `box-shadow` 脉冲 1.6s。
- `prefers-reduced-motion` 下关闭脉冲，只保留颜色变化。
- 暗色主题用现有 CSS 变量，别写死。

---

## 五、代码改动清单（文件级）

| 文件 | 改动 | 说明 |
| --- | --- | --- |
| `packages/contracts/index.ts` | `Api` 增加 `speech.transcribe()`；`Settings` 增加 `speech?` 配置；新增 `SpeechRequest/SpeechResult` | 约 628 行 `Api`，548 行 `Settings` |
| `apps/desktop/preload.ts` | 映射 `ipcRenderer.invoke("speech:transcribe", input)` | 与 `securityRules` 同款写法 |
| `apps/desktop/main.ts` | ① 权限放行 `media`；② 补 `setPermissionCheckHandler`；③ `ipcMain.handle("speech:transcribe")` | 325 行附近 |
| `apps/desktop/voice-input.ts`（新） | `useVoiceInput()` hook：权限、录音、电平、计时、取消、重试、错误映射 | 纯逻辑，可单测 |
| `apps/desktop/voice-button.tsx`（新） | 麦克风按钮三态组件 + 计时 + 波形 + 取消浮层 | 只吃 props，不碰业务 |
| `apps/desktop/composer.tsx` | `TaskComposer` 增加 `mic?: ReactNode`，ask/do 各插一处（`send` 之前） | 改动 3 行 |
| `apps/desktop/renderer.tsx` | ① `taskComposer()` 传 `mic`；② `EntryIconName` 加 `mic` / `mic-off`；③ 设置页「连接」加「语音输入」小节；④ 结果回填走 `onChange + setComposerVersion` | 2917 行 |
| `apps/desktop/style.css` | `.micbtn` / `[data-state="recording"]` / `.mic-wave` / `.mic-timer` | 1747 行附近 |
| `tests/` | `applyTranscript()` 纯函数单测（空值、光标插入、标点、超长） | 无 UI 依赖 |
| `e2e/` | 用 `--use-fake-device-for-media-stream` 注入假音频 + mock 转写接口 | 参考现有 `task-references.spec.ts` 的 mock 方式 |

---

## 六、关键实现细节（这些是真正会踩的坑）

### 1. 权限：必须两处一起改

```text
setPermissionRequestHandler((wc, permission, cb) =>
  cb(permission === "media" && isOwnWindow(wc)))        // 否则 getUserMedia 永远被拒
setPermissionCheckHandler((wc, permission) => permission === "media")
```

- 只放行本应用窗口，别对 `webview`/外链放行。
- Chromium 会**记住拒绝结果**。用户第一次点了「拒绝」，之后要提供恢复路径：`session.clearPermissionOverrides()` 或引导去系统设置。
- Windows 还有一层系统级开关（设置 → 隐私 → 麦克风 → 允许桌面应用访问），失败时要能给出一键跳转。

### 2. 录音格式：不要试图指定 16k 单声道

- `MediaRecorder` 默认 `audio/webm;codecs=opus`，实际 48kHz；`getUserMedia` 的 `sampleRate` 约束在 Chromium 上基本被忽略。
- opus 1 分钟约 0.5MB，主流 ASR 都吃 webm/opus，**直接上传即可**，不要为了 16k 引入 ffmpeg。
- 若服务端坚持要 16k PCM：用 `AudioWorklet` 自己降采样（约 +200 行），体积可压到 1/10，但要自己处理结束包和 WAV 头。建议二期再做。

### 3. contentEditable 回填：只能走 state，不能改 DOM

`TokenInput` 在 `useLayoutEffect` 里按 `value + chips` **全量重建 innerHTML**。所以：

- ❌ 直接 `execCommand("insertText")` 改 DOM → 下一次 `version` 变化就被覆盖。
- ✅ `onChange(newValue)` + `setComposerVersion(v => v + 1)` → 触发 `rebuild()`，自动 `placeEnd`。
- 想插到光标处：需要给 `TokenInput` 增加一个 `insertAtCursor(text)` 命令式方法（内部用 Range 插入文本节点后调用已有 `read()`），否则只能末尾追加。

### 4. 竞态：录音期间用户还在打字

- 录音开始时快照 `base = value`。
- 结束时若 `value !== base`，说明用户改过，**不要**用 `base + text` 覆盖，改为「当前光标插入」。
- 转写请求未返回时用户已经发送了消息 → 结果直接丢弃，不要往新会话里塞。

### 5. 主进程代理，不在渲染层直连

- 渲染层拿不到 apiKey（`contextIsolation: true` + `sandbox: true`），而且 CORS 会挡。
- 主进程统一出口：校验 mime / 大小 / 时长 → 组 `FormData` → 带 Bearer 或 provider key → 15s 超时 → 清洗文本（去控制字符、限长 5000）→ 返回。
- **不落临时文件**：`Blob → ArrayBuffer → IPC → new Blob() → fetch`，避免 temp 残留和清理逻辑。

### 6. 与安全中心保持一致（这个项目必须做）

- 语音会**把用户声音外发**，属于 `sensitiveData` 管辖范围：
  - `block` → 禁止上传，提示「当前安全策略禁止外发音频」；
  - `ask` → 复用现有确认弹层，一次性确认本次转写；
  - `off` → 直接上传。
- 审计只记 `语音转写 12s · 成功/失败`，**不记识别文本**，避免审计日志变成内容库。
- 若将来做本地 ASR（方案 C），则不走外发策略，但要在设置里明确标注「本地识别」。

### 7. 无障碍与键盘

- `aria-pressed` 表示录音状态，`aria-live="polite"` 播报「正在聆听 / 转写中 / 已插入」。
- 快捷键 `Ctrl+Shift+M` 开始/结束（避开 Win+H 和输入法）。
- 禁用条件与 plus 一致：`pending || createPending || currentRun`。

---

## 七、建议的服务端契约（方案 A）

```http
POST /api/v1/desktop-speech
Authorization: Bearer <token>
Content-Type: multipart/form-data
  audio: <webm/opus, ≤ 8MB>
  language: zh | en | auto
  duration_ms: 12345

200 { "text": "帮我把校本口径整理成一页说明", "language": "zh", "confidence": 0.94, "duration_ms": 12345 }
404 { "detail": "语音转写服务尚未开通" }   // 与 /desktop-media 的 404 文案风格保持一致
413 / 429 / 500 同理
```

同步返回即可，不必像 `/desktop-media` 那样异步轮询——语音只有 1~2 句，等 1~3 秒可接受。若后续要流式，再开 WebSocket。

---

## 八、分阶段落地

| 阶段 | 内容 | 预估 |
| --- | --- | --- |
| **P0 MVP** | 权限放行 + 点击录音 + 上传转写 + 文本回填 + 错误文案 | 1~2 天 |
| **P1 体验** | 波形、计时、取消、静音自动结束、快捷键、设置项（服务/语言/触发方式） | +2 天 |
| **P2 进阶** | 流式 partial（边说边出字）、本地 ASR 选项、说完自动发送、多语言/中英混说 | +3~5 天 |

---

## 九、验收标准

- [ ] 首次点击**弹出系统麦克风授权**（而不是静默失败）
- [ ] 拒绝授权后能一键跳系统设置并恢复，不需要重启应用
- [ ] 断网 / 未登录 / 服务未开通 → 明确文案，**输入框原有内容不丢**
- [ ] 转写期间可以继续打字，结果插到光标处，不覆盖
- [ ] 60s 录音在 3s 内出文本；120s 自动停止
- [ ] 取消后无残留请求、无临时文件
- [ ] `sensitiveData = block` 时无法上传且提示准确
- [ ] `tsc --noEmit`、单测、e2e 全绿；暗色主题下按钮对比度达标

---

## 十、风险

1. **服务端不排期** → 只能走方案 B，用户要自己找 whisper key，转化率会掉。建议先和服务端确认 `/desktop-speech` 可行性再开工。
2. **企业内网无外网** → 必须方案 C，包体积和分发是新的工程问题。
3. **安全软件拦麦克风**（360、火绒常见）→ 需要「录音无数据」的检测：录 1s 后若 RMS 恒为 0，提示检查系统权限而非直接报错。
4. **输入法冲突** → 中文输入法激活时 Enter 的 `isComposing` 已在 `TokenInput` 处理，语音按钮别抢 Enter 键。
