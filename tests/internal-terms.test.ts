import test from "node:test";
import assert from "node:assert/strict";
import { businessMarkdownText, businessProseText, businessScopeText, businessToolText } from "../apps/desktop/internal-terms";

test("展示层把内部工具名和脚本动作标识替换成业务词", () => {
  assert.equal(
    businessToolText("用 read_excel 读取表格，再调用 run_skill_action 执行"),
    "用 读取表格 读取表格，再调用 执行脚本 执行",
  );
  const scope = businessScopeText("由随包技能 delivery-classification 的脚本动作 classify-delivery 确定性判定");
  assert.ok(!scope.includes("delivery-classification"));
  assert.ok(!scope.includes("classify-delivery"));
  assert.ok(scope.includes("脚本动作"));
  assert.equal(businessToolText("list_materials 和 read_text"), "查看资料 和 读取文件");
});

test("正文只在技能/动作字样后去掉编号，不影响文件名与链接", () => {
  const prose = businessProseText("随包技能 quote-delivery-check 的动作 `classify-delivery` 判定；页面链接 [报告](artifact:e442a214-a655-46d7-9b42-06e35c00967f)，文件 报价-A.xlsx。");
  assert.ok(!prose.includes("quote-delivery-check"));
  assert.ok(!prose.includes("classify-delivery"));
  assert.ok(prose.includes("artifact:e442a214-a655-46d7-9b42-06e35c00967f"));
  assert.ok(prose.includes("报价-A.xlsx"));
});

test("正文去掉技能名称后的编号注记与内部记录编号", () => {
  const prose = businessProseText("随包技能：报价交期分级与明细汇总（quote-delivery-check）→ 动作（JavaScript）；技能 classify-delivery (id skill-c68c2e16) 由脚本判定。");
  assert.ok(!prose.includes("quote-delivery-check"));
  assert.ok(!prose.includes("classify-delivery"));
  assert.ok(!prose.includes("skill-c68c2e16"));
  assert.ok(prose.includes("报价交期分级与明细汇总"));
});

test("正文去掉位于动作字样之前的编号", () => {
  const prose = businessProseText("运行随包技能「交期分级判定」的 classify-delivery 动作，并保留文件名 报价-A.xlsx。");
  assert.ok(!prose.includes("classify-delivery"));
  assert.ok(prose.includes("报价-A.xlsx"));
});

test("Markdown 正文保留硬换行、缩进、代码缩进和行内连续空格", () => {
  const markdown = "第一行  \n第二行\n\n1. 主项\n   - 子项\n\n```js\n    nested();\n```\n\na  b `x  y`";
  assert.equal(businessMarkdownText(markdown), markdown);
});

test("Markdown 正文继续替换业务术语，但不改写代码和链接目标", () => {
  const markdown = [
    "用 read_excel 读取表格，随包技能 quote-delivery-check 的动作 `classify-delivery` 判定。",
    "页面链接 [报告](artifact:e442a214-a655-46d7-9b42-06e35c00967f)，文件 报价-A.xlsx。",
    "```js",
    "const read_text = 'read_excel  ';",
    "```",
    "随包技能",
    "quote-delivery-check",
  ].join("\n");
  const next = businessMarkdownText(markdown);
  assert.ok(next.includes("读取表格"));
  assert.ok(!next.includes("quote-delivery-check 的动作"));
  assert.ok(next.includes("`classify-delivery`"));
  assert.ok(next.includes("artifact:e442a214-a655-46d7-9b42-06e35c00967f"));
  assert.ok(next.includes("文件 报价-A.xlsx"));
  assert.ok(next.includes("const read_text = 'read_excel  '"));
  assert.ok(next.includes("随包技能\nquote-delivery-check"));
  assert.equal(businessProseText("第一段  第二段"), "第一段 第二段");
});
