import type { Entry, Run } from "../../packages/contracts";

const tools: Record<string, string> = {
  list_materials: "查看材料目录", read_text: "读取文本材料", read_excel: "读取报价表",
  read_expert_resource: "读取专家资源", load_skill: "读取技能说明", find_skills: "查找技能",
  read_skill_resource: "读取技能资源", create_report: "生成 Markdown 报告", create_word_report: "生成 Word 报告",
  search_rules: "检索规则", knowledge_search: "检索知识库", read_rule: "核对规则原文",
  plaza_read_document: "阅读知识广场资料", github_read_document: "读取外部资料",
  github_list_repositories: "查看授权仓库", expert_draft_get: "查看创建进度",
  expert_draft_question: "核对需求", expert_draft_patch: "保存配置",
  web_open: "打开网页", web_read: "阅读网页", web_click: "操作网页", web_type: "填写网页",
  web_login: "登录站点", web_wait_for_user: "等待网页操作", web_close: "关闭网页",
};
export type Step = {
  seq: number; label: string; status: "running" | "done" | "failed" | "unknown";
  detail?: string; materialKey?: string; error?: string;
};
export const isLive = (status: string) => ["running", "waiting", "cancelling"].includes(status);
export function projectTurn(run: Run, events: readonly Entry[]) {
  const steps: Step[] = [];
  const byCall = new Map<string, Step>();
  const closed = new Map<string, Entry>();
  const cards: Entry[] = [], artifacts: Entry[] = [], messages: Entry[] = [];
  const files = new Set<string>();
  let start: number | undefined, end: number | undefined;
  for (const e of events) {
    if (e.type === "run.started") start = e.at ?? undefined;
    else if (e.type === "run." + run.status) end = e.at ?? undefined;
    else if (e.type === "message.delta") messages.push(e);
    else if (e.type === "interaction.closed") closed.set(e.ref, e);
    else if (e.type === "artifact.created") artifacts.push(e);
    else if (e.type.startsWith("interaction.") || e.type === "expert.scope" ||
      e.type === "citation.added" || ["expert.enabled","expert.discarded","expert.scope-result"].includes(e.type) ||
      (e.type === "expert.answer" && !e.callId)) cards.push(e);
    else if (e.type.startsWith("tool.")) {
      const split = e.type === "tool.failed" ? e.text.indexOf(" · ") : -1;
      const name = split < 0 ? e.text : e.text.slice(0, split);
      let step = e.callId ? byCall.get(e.callId) : undefined;
      if (!step) {
        step = { seq: e.seq, label: tools[name] ?? name, materialKey: e.ref || undefined,
          detail: e.detail || undefined, status: "unknown" };
        steps.push(step);
        if (e.callId) byCall.set(e.callId, step);
      }
      if (e.type === "tool.started") step.status = e.callId && isLive(run.status) ? "running" : "unknown";
      if (e.type === "tool.finished") {
        step.status = "done";
        if ((name === "read_excel" || name === "read_text") && step.detail)
          files.add(step.materialKey || step.detail.toLowerCase());
      }
      if (e.type === "tool.failed") {
        step.status = "failed";
        step.error = split < 0 ? "执行失败" : e.text.slice(split + 3);
      }
    } else if (["skill.available", "skill.loaded", "web.status"].includes(e.type)) {
      const label = e.type === "skill.available" ? "可按需使用技能" : e.type === "skill.loaded" ? "已加载技能" : "网页进度";
      steps.push({ seq: e.seq, label, detail: e.text, status: "done" });
    }
  }
  const live = isLive(run.status);
  const latest = messages.at(-1);
  const final = run.status === "completed" ? run.result || latest?.text || "" : "";
  for (const msg of messages) {
    if ((live && msg === latest) || msg.text === final) continue;
    steps.push({ seq: msg.seq, label: "过程说明", detail: msg.text, status: "done" });
  }
  steps.sort((a,b) => a.seq - b.seq);
  const pending = cards.filter(e => live && run.status !== "cancelling" && e.type.startsWith("interaction.") && !closed.has(e.ref));
  const current = steps.findLast(s => s.status === "running");
  const failures = steps.filter(s => s.status === "failed").length;
  const totals = [files.size && "读取 " + files.size + " 份材料", artifacts.length && "生成 " + artifacts.length + " 份报告",
    failures && failures + " 个步骤失败"].filter(Boolean).join("，");
  const summary = pending.length ? "等待你" + (pending[0].type === "interaction.approval" ? "批准操作" :
    pending[0].type === "interaction.expert-scope" ? "确认可行范围" : "回答问题")
    : run.status === "cancelling" ? "正在停止任务" : live && current ? "正在" + current.label + (current.detail ? " · " + current.detail : "")
    : live ? "正在执行任务" : (run.status === "completed" ? "已完成" : "执行记录") +
      (totals ? " · " + totals : byCall.size ? " · 调用工具 " + byCall.size + " 次" : "");
  return { steps, cards, artifacts, closed, pending, final, summary, liveText: live ? latest?.text : "",
    duration: start !== undefined && end !== undefined ? Math.max(0, end - start) : undefined, start };
}
