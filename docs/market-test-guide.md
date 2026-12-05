# 三个市场（专家 / 技能 / 连接器）联调测试指南

> 面向桌面端 `steplume-desktop` 的能力目录。测试环境为本地后端 + 本地 HTTPS 代理，数据由脚本灌入。

## 一、账号

| 用途         | 用户名            | 密码           | 权限                           |
| ---------- | -------------- | ------------ | ---------------------------- |
| 管理端 / 上架下架 | `enjiu-admin`  | `Enjiu@2026` | `is_superuser = 1`，可发布、下架、停用 |
| 普通桌面用户     | `enjiu-tester` | `Enjiu@2026` | 只能浏览与安装                      |

已有的 `admin` 账号未改动（密码未知）。

## 二、启动（三个终端）

```bash
# 1) 后端（FastAPI，:8000）
cd D:/python_workspace/enjiu-mind-backend
PYTHONPATH=. D:/miniconda/envs/enjiu-mind/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2) HTTPS 代理（:8443，桌面端只接受 https）
cd D:/python_workspace/enjiu-mind-backend
node scripts/https-proxy.mjs

# 3) 管理端（Next.js，:4000）
cd D:/react_workspace/enjiu-mind-frontend
npm run dev
```

桌面端（二选一）：

```powershell
# 推荐：仓库根目录的一键脚本（已配好证书变量，并会检查代理是否在跑）
cd D:/desktop_workspace/enjiu-desktop
.\dev-local.ps1

# 或手动设置环境变量后启动
$env:NODE_EXTRA_CA_CERTS = "D:\python_workspace\enjiu-mind-backend\.certs\cert.pem"
npm run dev
```

> `NODE_EXTRA_CA_CERTS` 是为了让 Electron 信任本地自签证书。不加（或加了但 app 是之前启动的）会报「无法访问 Steplume 连接器服务」，真实原因是 `DEPTH_ZERO_SELF_SIGNED_CERT`，与账号无关。
>
> 注意：`VAR=value 命令` 是 bash 写法，PowerShell 不认，必须用 `$env:`；且变量只对设完之后启动的进程生效。

## 三、桌面端设置

设置 → 连接 → Steplume 账号：

- 服务地址：`https://127.0.0.1:8443/api/v1`
- 用户名 / 密码：见上表

## 四、已灌入的数据

| 市场  | 条数 | 说明                                                 |
| --- | -- | -------------------------------------------------- |
| 专家  | 26 | 4 个分类；2 条 `paid`、1 条 `subscription`；安装量已打散便于验证「最热」 |
| 技能  | 6  | 可直接安装                                              |
| 连接器 | 4  | `auth = none`，安装后可用「连接」按钮走 OAuth 流程（示例域名不会真的授权）    |

## 五、搜索字段（读自后端实现，非推测）

| 市场  | 匹配字段                                                                          |
| --- | ----------------------------------------------------------------------------- |
| 专家  | `display_name`、`profession`、`category`、`bundle` —— **不含 description、不含 tags** |
| 技能  | `name`、`description`、`category`、`slug`                                        |
| 连接器 | `name`、`display_name`、`description`、`category`、`slug`                         |

均为 `LIKE %关键词%`，大小写按数据库排序规则。

验证技巧：搜「校本教研」命中（display_name），搜「整理」不命中专家（description 不参与），搜「教案」命中技能（description 参与）。

## 六、测试用例

### 专家市场

1. 首屏 24 条，底部「加载更多 · 还有 2 个」→ 点一次到底，按钮消失。
2. 搜索「教研」→ 6 条；搜索「整理」→ 0 条并提示「没有找到匹配的专家」。
3. 排序「最热」→ 安装量降序；「综合 / 最新」顺序相同（后端只支持 `updated/installs/name`，属已知限制）。
4. 安装 `seed-expert-01` → 卡片变「已安装/已聘用」，新建任务页出现该专家。
5. 卸载 → 从「我的专家」消失。
6. 详情抽屉 → 分享码 → 用另一个账号输入分享码安装。
7. 手动再发布同 bundle 的 `1.0.1` → 已装 `1.0.0` 的卡片出现「更新」。
8. `paid` / `subscription` 条目状态显示「需授权」，安装后运行时会被 gate 拦截。
9. 未登录 / token 失效 → 市场整块留白（当前产品规则）。

### 技能市场

1. 远程有 6 条 → 「远程技能市场」面板出现；把数据清空后面板整块消失。
2. 搜索走服务端；搜「润色」命中 description。
3. 安装 → 出现在「我的技能」，可启用/停用。
4. 管理端把某技能加入 `disabled` → 桌面显示「已被管理员停用」。
5. 管理端配置 `approval_rules` → 安装前弹确认。

### 连接器市场

1. 登录后 4 条；搜索「审批」命中。
2. 安装 → 「我的连接器」出现；点「连接」走 OAuth（示例 URL 会失败，属预期）。
3. 停用 / 启用 / 卸载。

### 边界

- 快速连打搜索词，结果不应互相覆盖（有请求令牌保护）。
- 窗口缩到 720px，列宽与按钮不溢出。
- 三个 tab 空数据时：范围切换下方整块留白，不显示排序、「全部」、文案。

## 七、数据维护与回滚

```sql
-- 清空种子（保留表结构）
DELETE FROM expert_market_versions WHERE item_id IN (SELECT id FROM expert_market_items WHERE bundle LIKE 'seed-expert-%');
DELETE FROM expert_market_items WHERE bundle LIKE 'seed-expert-%';
DELETE FROM skill_market_versions WHERE item_id IN (SELECT id FROM skill_market_items WHERE slug IN ('lesson-plan','grade-report','meeting-minutes','quote-check','archive-naming','paper-polish'));
DELETE FROM skill_market_items WHERE slug IN ('lesson-plan','grade-report','meeting-minutes','quote-check','archive-naming','paper-polish');
DELETE FROM connector_market_items WHERE slug IN ('school-lms','grade-system','oa-approval','library-api');
```

```bash
# 删除测试账号
# DELETE FROM users WHERE username IN ('enjiu-admin','enjiu-tester');

# 回退市场表迁移（会删掉 skill_market_* / connector_market_*）
PYTHONPATH=. D:/miniconda/envs/enjiu-mind/python.exe -m alembic downgrade 0095_expert_market_p2
```
