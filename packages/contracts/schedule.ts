import type { ConnectorDocument } from "./index";

export type ScheduleFrequency = "once" | "daily" | "workday" | "weekly" | "biweekly" | "monthly" | "semester" | "interval";
export type SchedulePlanState = "active" | "paused" | "ended";
export type ScheduleRunState = "queued" | "running" | "completed" | "review" | "discarded" | "failed" | "authorization" | "cancelled";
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
  workspace?: string;
  skills: string[];
  connectorBinding?: string;
  browseConnector: boolean;
  documents: ConnectorDocument[];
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

export interface ScheduleSnapshot {
  plans: SchedulePlan[];
  runs: ScheduleRun[];
  templates: ScheduleTemplate[];
  defaults: ScheduleOptions;
}