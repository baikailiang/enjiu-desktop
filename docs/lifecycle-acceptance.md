# 专家、技能与连接器生命周期验收记录

- 日期：2026-11-27
- 桌面端：`D:\desktop_workspace\enjiu-desktop`
- 后端：`D:\python_workspace\enjiu-mind-backend`
- 范围：专家解聘/重聘用、独立技能停用/启用/真实卸载、GitHub OAuth 解绑一致性。

## 1. 自动化验证

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm test` | 63 项全部通过 |
| `npm run smoke` | 通过 |
| 后端 `pytest tests/test_desktop_connectors.py -q` | 7 项全部通过 |
| `alembic heads` | 单一 head：`0093_desktop_connector_revocation` |

新增或更新覆盖：

- 聘用状态写入失败时回滚内存，保留上一次成功状态。
- 技能停用后正文、资源和版本仍存在；重新启用复用原版本。
- 技能卸载后受管 `library/<id>`、`drafts/<id>` 和 `.uninstalled` 标记实际删除，源文件和导出副本保留。
- 停用或卸载技能后，历史会话也不能再加载该技能；必用技能缺失会明确报错，按需技能从可加载目录移除。
- 运行记录保存技能名称和版本，旧会话可展示曾使用的技能。
- GitHub 撤销失败保留 `credential`、账号和绑定，状态为 `revoke_failed`；重试成功后才清理。
- GitHub 撤销调用前，数据库已提交 `revoking`，待处理 OAuth 已取消。
- 远端撤销成功但本地提交失败的恢复重试、重复解绑保护、旧解绑不清理新绑定均有测试。

## 2. Windows Electron 界面验收

使用临时用户目录和预置的合法本地包，通过真实 Electron 界面操作：

### 专家

1. 自定义专家以 `v1` 显示在“我的专家”。
2. 点击“解聘”后，目录状态变为“已解聘”，提示在保存成功后出现。
3. 关闭并重启应用，专家仍为“已解聘”，`experts/library/<id>/versions/v1` 仍然存在。
4. 点击“聘用并开工”，状态恢复为“已聘用”，专家 ID 和版本仍为原值。

### 技能

1. 独立技能以 `v1` 显示在“我的技能”。
2. 点击“停用技能”后显示“已停用”，`skills/library/<id>/versions/v1` 仍存在。
3. 点击“重新启用”后恢复“已安装”。
4. 确认卸载后，技能从目录消失；`library/<id>`、`drafts/<id>` 和状态标记均实际删除。

### 核对结果

- 页面提示、能力目录状态和磁盘状态一致。
- 任务执行层由真实 DSH + 模型协议夹具测试覆盖：工具调用、审批、按需技能加载、停用/卸载后拒绝加载均通过。
- GitHub 上游撤销使用 monkeypatch 验证调用顺序、失败和重试；未使用真实 GitHub 账号或真实网络授权。

## 3. 部署与边界

- 后端需执行迁移 `0093_desktop_connector_revocation`，为绑定增加 `credential_version`、`revoke_requested_at`、`revoke_error`。
- 本次 Windows 界面验收使用开发态 Electron，未重新制作安装包。
- 文件占用通过删除失败路径处理并返回明确错误；自动化测试验证真实目录删除，未模拟操作系统级文件锁。
- 真实 GitHub App、真实企业账号和安装版升级链路仍需部署环境验收。
