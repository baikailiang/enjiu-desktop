export interface TaskReference {
  kind: "artifact" | "reply";
  id: string;
}

export interface TaskReferenceSource extends TaskReference {
  title: string;
  taskTitle: string;
  sessionId: string;
  runId: string;
  projectName?: string;
  at?: number;
}

export interface TaskReferenceCandidate extends TaskReferenceSource {
  availability: "ready" | "pending" | "unavailable";
  format?: string;
  preview?: string;
}

export interface TaskReferenceQuery {
  sessionId?: string;
  projectId?: string;
  includeOtherTasks?: boolean;
}

export interface TaskReferenceChoices {
  candidates: TaskReferenceCandidate[];
  latestRunId?: string;
  pendingTasks: Pick<TaskReferenceSource, "runId" | "taskTitle" | "projectName">[];
}
