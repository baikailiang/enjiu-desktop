export const projectIcons = ["folder", "briefcase", "book", "note", "chart", "grid", "star", "tag", "heart", "flag", "globe", "spark", "rocket", "bulb"] as const;
export const projectColors = ["#49856b", "#449f77", "#236eca", "#b8700f", "#c4484e", "#bb4f84", "#725bd3", "#9c7800", "#bd5924", "#228d87", "#3585b8", "#657285", "#8664a4", "#547a72"] as const;
export type ProjectIcon = (typeof projectIcons)[number];
export type ProjectColor = (typeof projectColors)[number];

export interface ProjectDetails {
  name: string;
  icon: ProjectIcon;
  color: ProjectColor;
}
export interface ProjectRootPick {
  token: string;
  name: string;
  path: string;
}

export interface Project {
  id: string;
  name: string;
  root: string;
  folders: { id: string; path: string }[];
  status: "active" | "archived" | "removed";
  updated: number;
  pinnedAt?: number;
  icon?: ProjectIcon;
  color?: ProjectColor;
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
  pickRoot(): Promise<ProjectRootPick | undefined>;
  /** 选择本地文件夹作为分组：已关联同一目录时复用，否则以文件夹名创建。 */
  pickFolderGroup(): Promise<Project | undefined>;
  save(details: ProjectDetails, rootToken?: string, projectId?: string, folderTokens?: string[]): Promise<Project>;
  /** 把普通分组关联到本地文件夹：新建关联目录的分组，组内会话一并迁入。 */
  fromGroup(groupId: string, details: ProjectDetails, rootToken?: string, folderTokens?: string[]): Promise<Project>;
  renameTask(session: string, title: string): Promise<void>;
  deleteTask(session: string): Promise<void>;
  pinTask(session: string, pinned: boolean): Promise<void>;
  archiveTask(session: string, archived: boolean): Promise<void>;
  pin(id: string, pinned: boolean): Promise<void>;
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
