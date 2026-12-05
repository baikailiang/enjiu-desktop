import type { DatabaseSync } from "node:sqlite";
import { isPendingTask } from "../../packages/contracts";
import type {
  TaskReference, TaskReferenceCandidate, TaskReferenceChoices, TaskReferenceQuery, TaskReferenceSource,
} from "../../packages/contracts/task-references";

type RunRow = {
  runId: string;
  sessionId: string;
  taskTitle: string;
  projectName: string | null;
  at: number | null;
  status: string;
};

type ArtifactRow = { id: string; format: string; title: string; state: string | null; at: number | null };

export function createTaskReferences(db: DatabaseSync, access: {
  canReadRun(session: string, run: string): boolean;
  canReadArtifact(id: string): boolean;
}) {
  const runFrom = `FROM runs r JOIN sessions s ON s.id=r.session
    LEFT JOIN projects p ON p.id=s.projectId`;
  const visibleType = `s.teamThread IS NULL AND s.trial=0 AND r.trial=0
    AND s.agentId NOT IN ('expert-builder','skill-builder') AND r.draftId IS NULL`;
  const runColumns = `r.id AS runId, s.id AS sessionId, s.title AS taskTitle, p.name AS projectName, r.status,
    (SELECT at FROM events WHERE run=r.id ORDER BY seq LIMIT 1) AS at`;
  const listRuns = db.prepare(`SELECT ${runColumns}, substr(trim(r.result), 1, 160) AS preview
    ${runFrom} WHERE ${visibleType} AND (? IS NULL OR s.id=?)
    ORDER BY (s.id=?) DESC, (? IS NOT NULL AND COALESCE(s.projectId,'')=?) DESC, r.rowid DESC`);
  const findRun = db.prepare(`SELECT ${runColumns}, r.result ${runFrom} WHERE ${visibleType} AND r.id=?`);
  const artifactColumns = `a.id, a.format, f.state, e.at,
    COALESCE(NULLIF(e.detail,''), f.name, '任务产物') AS title`;
  const artifactFrom = `FROM artifacts a LEFT JOIN artifact_files f ON f.id=a.id
    LEFT JOIN events e ON e.seq=(SELECT seq FROM events WHERE run=a.run AND ref=a.id AND type='artifact.created' ORDER BY seq LIMIT 1)`;
  const listArtifacts = db.prepare(`SELECT ${artifactColumns} ${artifactFrom} WHERE a.run=? ORDER BY a.rowid DESC`);
  const findArtifact = db.prepare(`SELECT ${artifactColumns}, a.run ${artifactFrom} WHERE a.id=?`);

  function source(run: RunRow, ref: TaskReference, title: string): TaskReferenceSource {
    return {
      ...ref, title, sessionId: run.sessionId, runId: run.runId, taskTitle: run.taskTitle,
      projectName: run.projectName ?? undefined, at: run.at ?? undefined,
    };
  }

  function artifactSource(run: RunRow, artifact: ArtifactRow) {
    const extension = "." + artifact.format;
    const title = artifact.title.toLowerCase().endsWith(extension.toLowerCase()) ? artifact.title : artifact.title + extension;
    return source({ ...run, at: artifact.at ?? run.at }, { kind: "artifact", id: artifact.id }, title);
  }

  function list(query: TaskReferenceQuery): TaskReferenceChoices {
    const scope = query.includeOtherTasks ? null : query.sessionId ?? null;
    const rows = listRuns.iterate(scope, scope, query.sessionId ?? "", query.projectId ?? null, query.projectId ?? "");
    const candidates: TaskReferenceCandidate[] = [];
    const pendingTasks: TaskReferenceChoices["pendingTasks"] = [];
    let latestRunId: string | undefined;
    let count = 0;
    for (const row of rows as unknown as Iterable<RunRow & { preview: string }>) {
      if (!access.canReadRun(row.sessionId, row.runId)) continue;
      if (row.sessionId === query.sessionId && !latestRunId) latestRunId = row.runId;
      const artifacts = listArtifacts.all(row.runId) as unknown as ArtifactRow[];
      for (const item of artifacts) {
        const availability = item.state === "pending" ? "pending"
          : item.state === "saved" && access.canReadArtifact(item.id) ? "ready" : "unavailable";
        candidates.push({ ...artifactSource(row, item), format: item.format, availability });
      }
      if (row.status === "completed" && row.preview) {
        candidates.push({ ...source(row, { kind: "reply", id: row.runId }, "历史答复"),
          preview: row.preview, availability: "ready" });
      }
      if (!artifacts.length && isPendingTask(row.status)) {
        pendingTasks.push({ runId: row.runId, taskTitle: row.taskTitle, projectName: row.projectName ?? undefined });
      }
      if (++count >= 24) break;
    }
    return { candidates, latestRunId, pendingTasks };
  }

  function resolve(ref: TaskReference): { source: TaskReferenceSource; reply?: string } {
    if (!ref || !["artifact", "reply"].includes(ref.kind) || typeof ref.id !== "string" ||
        !ref.id || ref.id.length > 128) throw Error("任务引用无效");
    const artifact = ref.kind === "artifact"
      ? findArtifact.get(ref.id) as unknown as (ArtifactRow & { run: string }) | undefined : undefined;
    const runId = ref.kind === "reply" ? ref.id : artifact?.run;
    const run = runId ? findRun.get(runId) as unknown as (RunRow & { result: string }) | undefined : undefined;
    if (!run || !access.canReadRun(run.sessionId, run.runId)) throw Error("引用来源已失效或无权访问，请重新选择");
    if (artifact) {
      if (artifact.state !== "saved" || !access.canReadArtifact(artifact.id))
        throw Error("所引用的产物尚未保存、已移动或不可读，请重新选择");
      return { source: artifactSource(run, artifact) };
    }
    const reply = run.result.trim();
    if (run.status !== "completed" || !reply) throw Error("引用的历史答复已不可用，请重新选择");
    return { source: source(run, { kind: "reply", id: run.runId }, "历史答复"),
      reply: reply.length <= 12000 ? reply : reply.slice(0, 12000) + "\n[历史答复已截断]" };
  }

  return { list, resolve };
}
