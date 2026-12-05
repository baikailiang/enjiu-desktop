import type { LocalTeamRun } from "./team";
import type { MaterialPick } from "./index";
import type { LibraryFileBytes } from "./library";

export type CollabRole = "admin" | "editor" | "viewer";
export type CollabBoardStatus = "todo" | "in_progress" | "done";
export interface CollabCardUpdate {
  expected_version: number;
  board_status: CollabBoardStatus;
  assignee_id: number | null;
  due_on: string | null;
  note: string;
}
export interface CollabHandoff {
  id: number;
  actor: string | null;
  from_user: string | null;
  to_user: string | null;
  note: string;
  last_completed_task_id: number | null;
  last_completed_position: number | null;
  created_at: string;
}

export interface CollabProject {
  id: string;
  name: string;
  owner_id: number;
  role: CollabRole;
}

export interface CollabMember {
  id: number;
  username: string;
  role: CollabRole;
}

export interface CollabThread {
  id: string;
  project_id: string;
  title: string;
  board_status: CollabBoardStatus;
  assignee_id: number | null;
  due_on: string | null;
  card_version: number;
}

export interface CollabProjectDetails extends CollabProject {
  members: CollabMember[];
  threads: CollabThread[];
}

export interface CollabArtifact {
  id: number;
  name: string;
  size: number;
}

export interface CollabProjectFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploader_id: number;
  created_at: string;
  source_thread_id: string | null;
  source_artifact_id: number | null;
  can_remove: boolean;
}

export interface CollabProjectFiles {
  items: CollabProjectFile[];
  next_offset: number | null;
  role: CollabRole;
}

export interface CollabRepository {
  repository: string | null;
  branch: string | null;
  role: CollabRole;
  enabled: boolean;
  publish_enabled: boolean;
}

export interface CollabRepoJob {
  id: string;
  repository: string;
  branch: string;
  base_sha: string;
  instruction: string;
  status: "queued" | "running" | "ready" | "no_changes" | "failed" | "cancelled" | "publishing" | "published";
  error: string | null;
  patch_digest: string | null;
  test_status: "passed" | "failed" | "timeout" | "skipped" | null;
  pr_url: string | null;
  can_cancel: boolean;
  can_publish: boolean;
  patch?: string | null;
  test_output?: string | null;
  changed_paths?: string[];
}

export interface CollabRepoJobInput {
  client_request_id: string;
  instruction: string;
  paths: string[];
  test_profile: "none" | "python-unittest";
}

export interface CollabFileUploadProgress {
  id: string;
  sent: number;
  total: number;
}

export interface CollabPendingInput {
  request_id: string;
  kind: "ask" | "approval";
  question?: string;
  summary?: string;
  options?: string;
  allow_free_text?: boolean;
}

export interface CollabTurn {
  source?: "backend" | "local-team";
  id: number;
  position: number;
  author_id: number;
  author: string;
  text: string;
  status: "queued" | "running" | "completed" | "failed" | "stopped";
  created_at: string;
  result: string;
  error: string;
  plan: Array<{ id: string; title: string; status?: string }>;
  progress: string[];
  pending_input: CollabPendingInput | null;
  can_approve: boolean;
  queue_position: number | null;
  dispatch_state: "waiting" | "confirming" | "stopping" | null;
  can_stop: boolean;
  can_retry: boolean;
  retry_of_id: number | null;
  artifacts: CollabArtifact[];
  files?: MaterialPick[];
}

export interface CollabSnapshot {
  thread: CollabThread;
  role: CollabRole;
  turns: CollabTurn[];
  active_turn: CollabTurn | null;
  handoffs: CollabHandoff[];
  before: number | null;
}

export type CollabWatchEvent =
  | { type: "snapshot"; snapshot: CollabSnapshot }
  | { type: "connecting" | "connected" | "revoked" }
  | { type: "error"; message: string };

export interface CollabApi {
  listProjects(): Promise<CollabProject[]>;
  createProject(name: string): Promise<CollabProject>;
  getProject(id: string): Promise<CollabProjectDetails>;
  setMember(project: string, username: string, role: CollabRole): Promise<CollabMember>;
  removeMember(project: string, member: number): Promise<void>;
  createThread(project: string, title: string): Promise<CollabThread>;
  getThread(id: string, before?: number): Promise<CollabSnapshot>;
  sendMessage(thread: string, text: string, requestId: string, projectFileIds?: string[]): Promise<{ id: number }>;
  localTeamRuns(thread: string): Promise<LocalTeamRun[]>;
  startLocalTeam(thread: string, text: string, requestId: string, files: string[], previous?: string, projectFileIds?: string[]): Promise<string>;
  stopLocalTeam(thread: string, run: string): Promise<void>;
  publishLocalTeam(thread: string, run: string): Promise<{ id: number }>;
  pickLocalTeamFiles(): Promise<MaterialPick[]>;
  reply(thread: string, turn: number, input: { request_id: string; answer?: string; approved?: boolean }): Promise<void>;
  updateCard(thread: string, update: CollabCardUpdate): Promise<CollabThread>;
  stopTurn(thread: string, turn: number): Promise<{ id: number }>;
  retryTurn(thread: string, turn: number, requestId: string): Promise<{ id: number }>;
  download(thread: string, artifact: number, name: string): Promise<boolean>;
  listProjectFiles(project: string, query?: string, offset?: number): Promise<CollabProjectFiles>;
  pickProjectFile(project: string): Promise<MaterialPick | undefined>;
  uploadProjectFile(project: string, pickId: string): Promise<CollabProjectFile>;
  onProjectFileProgress(listener: (progress: CollabFileUploadProgress) => void): () => void;
  previewProjectFile(project: string, file: string, name: string): Promise<LibraryFileBytes>;
  downloadProjectFile(project: string, file: string, name: string): Promise<boolean>;
  removeProjectFile(project: string, file: string): Promise<void>;
  archiveArtifact(thread: string, artifact: number): Promise<CollabProjectFile>;
  getRepository(project: string): Promise<CollabRepository>;
  bindRepository(project: string, repository: string, branch: string): Promise<CollabRepository>;
  listRepoJobs(thread: string): Promise<{ items: CollabRepoJob[] }>;
  startRepoJob(thread: string, input: CollabRepoJobInput): Promise<CollabRepoJob>;
  getRepoJob(thread: string, job: string): Promise<CollabRepoJob>;
  cancelRepoJob(thread: string, job: string): Promise<void>;
  downloadRepoPatch(thread: string, job: string): Promise<boolean>;
  publishRepoJob(thread: string, job: string, digest: string): Promise<CollabRepoJob>;
  subscribe(id: string, token: string): Promise<void>;
  unsubscribe(token: string): Promise<void>;
  onEvent(listener: (token: string, event: CollabWatchEvent) => void): () => void;
}
