# 专家市场 E2E

本地用例只需要构建产物：

```bash
npm run build
npm run e2e
```

真实市场链路需要可登录的测试后端，建议用专用租户并设置以下环境变量：

| 变量 | 用途 |
|---|---|
| `STEPLUME_E2E_MARKET` | 设为 `1` 才运行真实市场用例 |
| `STEPLUME_E2E_ENDPOINT` | 以 `/api/v1` 结尾的 HTTPS 测试地址 |
| `STEPLUME_E2E_USERNAME` / `STEPLUME_E2E_PASSWORD` | 普通用户账号 |
| `STEPLUME_E2E_ADMIN_TOKEN` | 发布、下架、授权/撤销用的管理员令牌 |

后续补入的 6 条场景：

1. 安装 → 自动聘用 → 开工，运行记录带 `market-` 专家 ID。
2. 下载包被篡改时拒装，本地不出现安装目录和聘用记录。
3. 付费/订阅未授权时可安装但开工被拒，授权后开工成功。
4. 授权后撤销，不重启应用再次开工被拒。
5. 下架后：已安装用户可开工，从未安装用户被拒。
6. 分享码深链 `steplume://expert/install?code=...` 可完成安装并聘用。

测试产生的专家条目、版本、安装记录、授权、分享码和本地 `userData` 需要在 `afterAll` 清理，并归档清理日志。