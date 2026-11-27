export interface Project {
  id: string;
  name: string;
  root: string;
  folders: { id: string; path: string }[];
  status: "active" | "archived" | "removed";
  updated: number;
}
export interface ProjectArtifact {
  id: string;
  session: string;
  title: string;
  format: string;
  state: "saved" | "pending" | "failed";
  message: string;
}
export interface StorageUsage {
  root: string;
  data: string;
  applicationBytes: number;
  cacheBytes: number;
}
export interface ProjectApi {
  create(name: string): Promise<Project | undefined>;
  change(
    id: string,
    action:
      | "rename"
      | "archive"
      | "restore"
      | "remove"
      | "relocate"
      | "addFolder"
      | "removeFolder",
    value?: string,
  ): Promise<void>;
  artifacts(id: string): Promise<ProjectArtifact[]>;
  openProject(id: string): Promise<void>;
  openTask(session: string): Promise<void>;
  artifact(id: string, action: "open" | "reveal" | "retry"): Promise<void>;
  storage(): Promise<StorageUsage>;
  chooseDefault(): Promise<void>;
  openDefault(): Promise<void>;
  clearCache(): Promise<number>;
}
