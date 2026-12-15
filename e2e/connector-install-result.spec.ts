import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { electron } from "./desktop-auth-fixture";
import type { ConnectorMarketItemInfo, ConnectorPluginInfo } from "../packages/contracts";

test("连接器安装界面按接口结果显示失败、待确认或已安装的连接状态", async () => {
  const profile = await mkdtemp(join(tmpdir(), "steplume-connector-install-result-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const item: ConnectorMarketItemInfo = {
      id: 1, slug: "fixture-connector", name: "资料系统", display_name: "资料系统",
      description: "读取测试资料", category: "办公", tags: [], visibility: "public",
      status: "active", latest_version: "1.0.0", install_count: 0, publisher_name: "测试",
    };
    const plugin: ConnectorPluginInfo = {
      slug: item.slug, name: item.name, displayName: item.display_name, description: item.description,
      category: item.category, version: item.latest_version, enabled: true, installedAt: 1,
      authType: "oauth", mcpUrl: "https://fixture.invalid/mcp", status: "未连接",
    };
    app = await electron.launch({ args: [".", "--user-data-dir=" + profile, "--disable-gpu"], env });
    const page = await app.firstWindow();
    await page.locator(".app-body").waitFor();
    await app.evaluate(({ ipcMain }, { item, plugin }) => {
      let attempts = 0;
      const handlers = {
        connectorAccount: () => ({ endpoint: "https://fixture.invalid", username: "测试用户" }),
        connectorPlugins: () => attempts >= 3 ? [plugin] : [],
        connectorMarket: () => ({ items: [item], total: 1, page: 1, page_size: 20 }),
        connectorMarketConfig: () => ({ disabled: [], approval_rules: {} }),
        connectorMarketInstall: (_event: unknown, slug: string, version: string) => {
          if (slug !== item.slug || version !== item.latest_version) throw Error("选择的连接器版本错误");
          attempts++;
          if (attempts === 1) throw Error("连接器包校验失败，请重新下载");
          return attempts === 2 ? [] : [plugin];
        },
      };
      for (const [name, handler] of Object.entries(handlers)) {
        ipcMain.removeHandler(name);
        ipcMain.handle(name, handler);
      }
    }, { item, plugin });
    await page.getByRole("button", { name: "能力扩展", exact: true }).click();
    await page.getByRole("navigation", { name: "能力分类" }).getByRole("button", { name: "连接器", exact: true }).click();
    await page.getByRole("button", { name: /^连接器市场/ }).click();
    const market = page.getByRole("region", { name: "连接器市场" });
    const install = market.getByRole("button", { name: "安装", exact: true });
    await install.click();
    await expect(page.getByText("连接器安装失败。连接器包校验失败，请重新下载", { exact: true })).toBeVisible();
    await install.click();
    await expect(page.getByText("暂未确认连接器安装结果，请刷新后查看。", { exact: true })).toBeVisible();
    await install.click();
    await expect(page.getByText("已安装连接器「资料系统」 · v1.0.0。当前状态为「未连接」。", { exact: true })).toBeVisible();
    await expect(market.getByLabel("已安装", { exact: true })).toBeVisible();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
});
