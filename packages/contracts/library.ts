export type LibrarySource = "personal" | "artifacts" | "recent" | "favorites" | "team" | "org";
export const artifactLibraryRoot = "root";

export interface LibraryEntry {
  ref: string;
  source: "personal" | "artifact" | "team" | "org";
  kind: "file" | "folder" | "artifact";
  name: string;
  size: number;
  detail: string;
  parent: string | null;
  favorite: boolean;
  opened: number;
  updated: number;
  session?: string;
  artifactFormat?: string;
  artifactState?: "pending" | "saved" | "failed";
  teamId?: string;
  teamName?: string;
  teamRole?: LibraryTeamRole;
  teamItemId?: string;
  teamItemKind?: "file" | "folder";
  folderId?: string;
  canEdit?: boolean;
  createdBy?: number;
  createdByName?: string;
  orgId?: number;
  orgName?: string;
  orgMaterialId?: number;
  orgVersion?: number;
}

export interface LibraryBreadcrumb {
  id: string;
  name: string;
}

export interface LibraryList {
  entries: LibraryEntry[];
  breadcrumbs: LibraryBreadcrumb[];
}

export interface LibraryListParams {
  source: LibrarySource;
  parent?: string | null;
  artifactFolder?: string;
  query?: string;
  flat?: boolean;
}

/** 预览所需的原始文件字节；渲染交给前端 FileViewer */
export interface LibraryFileBytes {
  name: string;
  buffer: Uint8Array;
  size: number;
}

export interface LibraryImportFailure {
  name: string;
  reason: string;
}

export interface LibraryImportResult {
  imported: LibraryEntry[];
  failed: LibraryImportFailure[];
}

export interface LibraryFolder {
  id: string;
  name: string;
  parent: string | null;
}

export type LibraryTeamRole = "admin" | "editor" | "viewer";

export interface LibraryTeam {
  id: string;
  name: string;
  ownerId: number;
  role: LibraryTeamRole;
  memberCount: number;
  materialCount?: number;
  createdAt: string;
  updatedAt?: string;
}

export interface LibraryTeamMember {
  id: number;
  username: string;
  role: LibraryTeamRole;
}

export interface LibraryTeamFolder {
  id: string;
  name: string;
  parentId: string;
}

export interface LibraryTeamView {
  role: LibraryTeamRole;
  currentUserId: number;
  items: LibraryEntry[];
  breadcrumbs: LibraryBreadcrumb[];
  folders: LibraryTeamFolder[];
}

export interface LibraryOrgLibrary {
  id: number;
  name: string;
  unitType: string;
  path: string;
  materialCount: number;
  updatedAt: string;
}

export interface LibraryOrgLibraryView {
  org: LibraryOrgLibrary;
  entries: LibraryEntry[];
}

export interface LibraryTeamUploadPick {
  token: string;
  name: string;
  size: number;
}

export interface LibraryTeamUploadProgress {
  uploadId: string;
  loaded: number;
  total: number;
}

export interface LibraryApi {
  list(params: LibraryListParams): Promise<LibraryList>;
  folders(): Promise<LibraryFolder[]>;
  import(parent?: string | null): Promise<LibraryImportResult>;
  bytes(ref: string): Promise<LibraryFileBytes>;
  open(ref: string): Promise<void>;
  artifactSession(ref: string): Promise<string>;
  revealArtifact(ref: string): Promise<void>;
  favorite(ref: string, favorite: boolean): Promise<void>;
  createFolder(parent: string | null, name: string): Promise<LibraryEntry>;
  rename(ref: string, name: string): Promise<void>;
  move(ref: string, parent: string | null): Promise<void>;
  delete(ref: string): Promise<void>;
  reveal(ref: string): Promise<void>;
  teams(): Promise<LibraryTeam[]>;
  createTeam(name: string): Promise<LibraryTeam>;
  teamMembers(teamId: string): Promise<LibraryTeamMember[]>;
  setTeamMember(teamId: string, username: string, role: LibraryTeamRole): Promise<LibraryTeamMember>;
  removeTeamMember(teamId: string, userId: number): Promise<void>;
  teamItems(teamId: string, folderId?: string, query?: string): Promise<LibraryTeamView>;
  pickTeam(query?: string): Promise<LibraryList>;
  teamCreateFolder(teamId: string, parentId: string, name: string): Promise<void>;
  teamRename(teamId: string, kind: "file" | "folder", id: string, name: string): Promise<void>;
  teamMove(teamId: string, kind: "file" | "folder", id: string, parentId: string): Promise<void>;
  teamRemove(teamId: string, kind: "file" | "folder", id: string): Promise<void>;
  teamPickFiles(): Promise<LibraryTeamUploadPick[]>;
  teamUpload(teamId: string, folderId: string, uploadId: string, token: string, name: string): Promise<LibraryEntry>;
  teamShare(ref: string, teamId: string, folderId: string, uploadId: string, name: string): Promise<LibraryEntry>;
  teamBytes(teamId: string, fileId: string, name: string): Promise<LibraryFileBytes>;
  teamOpen(teamId: string, fileId: string, name: string): Promise<void>;
  teamDownload(teamId: string, fileId: string, name: string): Promise<boolean>;
  orgLibraries(): Promise<LibraryOrgLibrary[]>;
  orgMaterials(orgId: number, query?: string): Promise<LibraryOrgLibraryView>;
  orgBytes(orgId: number, materialId: number, name: string): Promise<LibraryFileBytes>;
  orgDownload(orgId: number, materialId: number, name: string): Promise<boolean>;
  onTeamUploadProgress(fn: (progress: LibraryTeamUploadProgress) => void): () => void;
  onTeamAccessLost(fn: () => void): () => void;
}
