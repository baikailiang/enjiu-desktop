import type { ConnectorRunSelection } from "./index";

export type ScheduleFrequency = "once" | "daily" | "workday" | "weekly" | "biweekly" | "monthly" | "semester" | "interval";
export type SchedulePlanState = "active" | "paused" | "ended";
export type ScheduleRunState = "queued" | "running" | "completed" | "review" | "discarded" | "failed" | "authorization" | "cancelled" | "interrupted";
export type ScheduleTrigger = "scheduled" | "catchup" | "manual" | "retry";

export interface ScheduleOptions {
  notify: boolean;
  confirm: boolean;
  retries: number;
  failurePause: boolean;
  retention: number;
  intensity: "standard" | "deep";
}

export interface ScheduleDraft {
  projectId?: string;
  name: string;
  prompt: string;
  expertId: string;
  expertVersion?: string;
  workspace?: string;
  files?: Array<{ name: string; path: string }>;
  skills: string[];
  connectorSelections?: ConnectorRunSelection[];
  frequency: ScheduleFrequency;
  clock: string;
  startsOn: string;
  weekdays: number[];
  monthDay: number;
  intervalDays: number;
  semesterWeek: number;
  semesterStarts: string[];
  validity: "long" | "date" | "count";
  endsOn?: string;
  limit?: number;
  remind: boolean;
  options?: ScheduleOptions;
}

export interface ScheduleRecognition {
  draft: ScheduleDraft;
  notes: string[];
}

export interface SchedulePlan {
  id: string;
  revision: number;
  draft: ScheduleDraft;
  state: SchedulePlanState;
  nextAt?: number;
  count: number;
  reason?: string;
}

export interface ScheduleRun {
  id: string;
  planId: string;
  revision: number;
  name: string;
  prompt: string;
  expertId: string;
  trigger: ScheduleTrigger;
  status: ScheduleRunState;
  plannedAt: number;
  startedAt?: number;
  finishedAt?: number;
  runId?: string;
  session?: string;
  result?: string;
  retryOf?: string;
  attempt: number;
  unread: boolean;
  deletedPlan: boolean;
}

export interface ScheduleTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  draft: Partial<ScheduleDraft>;
  personal?: boolean;
}

export type ScheduleRunFilter = "all" | "completed" | "review" | "failed" | "unread";

export interface ScheduleRunCursor {
  plannedAt: number;
  id: string;
}

export interface ScheduleRunQuery {
  projectId?: string;
  filter?: ScheduleRunFilter;
  rangeDays?: number;
  cursor?: ScheduleRunCursor;
  limit?: number;
}

export interface ScheduleRunStats {
  weekTotal: number;
  weekCompleted: number;
  weekFinished: number;
  pending: number;
  unread: number;
  reviewByPlan: Record<string, number>;
}

export interface ScheduleView {
  plans: SchedulePlan[];
  latest: ScheduleRun[];
  runs: ScheduleRun[];
  stats: ScheduleRunStats;
  nextCursor?: ScheduleRunCursor;
  total: number;
  defaults: ScheduleOptions;
}

export interface ScheduleSnapshot {
  plans: SchedulePlan[];
  runs: ScheduleRun[];
  templates: ScheduleTemplate[];
  defaults: ScheduleOptions;
}
