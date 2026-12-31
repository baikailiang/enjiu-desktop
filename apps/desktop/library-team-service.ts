import { ConnectorHttpError } from "./connector-service";

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Binary = (path: string) => Promise<{ bytes: Buffer; type: string }>;
type Upload = <T>(
  path: string,
  filePath: string,
  onProgress?: (loaded: number, total: number) => void,
) => Promise<T>;

export interface TeamRaw {
  id: string;
  name: string;
  owner_id: number;
  role: "admin" | "editor" | "viewer";
  member_count: number;
  material_count?: number;
  created_at: string;
  updated_at?: string;
}

export interface TeamMemberRaw {
  id: number;
  username: string;
  role: "admin" | "editor" | "viewer";
}

export interface TeamItemRaw {
  id: string;
  kind: "file" | "folder";
  name: string;
  parent_id: string;
  path: string;
  size: number;
  mime: string;
  created_by: number;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
}

export interface TeamViewRaw {
  role: "admin" | "editor" | "viewer";
  current_user_id: number;
  items: TeamItemRaw[];
  breadcrumbs: Array<{ id: string; name: string }>;
  folders: Array<{ id: string; name: string; parent_id: string }>;
}

export interface TeamUploadRaw extends TeamItemRaw {}

function teamPath(teamId: string, suffix = "") {
  return "/library/teams/" + encodeURIComponent(teamId) + suffix;
}

export function createLibraryTeamService(options: {
  request: Request;
  binary: Binary;
  upload: Upload;
  onAccessLost: () => void;
}) {
  async function guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof ConnectorHttpError &&
        (error.status === 401 || error.status === 404)
      )
        options.onAccessLost();
      throw error;
    }
  }

  return {
    listTeams: () =>
      guarded(async () => (await options.request<{ items: TeamRaw[] }>("/library/teams")).items),
    createTeam: (name: string) =>
      guarded(() =>
        options.request<TeamRaw>("/library/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        }),
      ),
    members: (teamId: string) =>
      guarded(async () => {
        const value = await options.request<{ members: TeamMemberRaw[] }>(teamPath(teamId));
        return value.members;
      }),
    setMember: (teamId: string, username: string, role: string) =>
      guarded(() =>
        options.request<TeamMemberRaw>(teamPath(teamId) + "/members", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, role }),
        }),
      ),
    removeMember: (teamId: string, userId: number) =>
      guarded(() =>
        options.request<void>(teamPath(teamId) + "/members/" + encodeURIComponent(String(userId)), {
          method: "DELETE",
        }),
      ),
    items: (teamId: string, folderId = "", query = "") => {
      const search = new URLSearchParams();
      if (folderId) search.set("folder_id", folderId);
      if (query.trim()) search.set("q", query.trim().slice(0, 100));
      const suffix = search.size ? "?" + search.toString() : "";
      return guarded(() => options.request<TeamViewRaw>(teamPath(teamId) + "/items" + suffix));
    },
    createFolder: (teamId: string, parentId: string, name: string) =>
      guarded(() =>
        options.request<TeamItemRaw>(teamPath(teamId) + "/folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parent_id: parentId, name }),
        }),
      ),
    rename: (teamId: string, kind: "file" | "folder", id: string, name: string) =>
      guarded(() =>
        options.request<TeamItemRaw>(
          teamPath(teamId) + (kind === "folder" ? "/folders/" : "/files/") + encodeURIComponent(id),
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
          },
        ),
      ),
    move: (teamId: string, kind: "file" | "folder", id: string, parentId: string) =>
      guarded(() =>
        options.request<TeamItemRaw>(
          teamPath(teamId) +
            (kind === "folder" ? "/folders/" : "/files/") +
            encodeURIComponent(id) +
            "/move",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(kind === "folder" ? { parent_id: parentId } : { folder_id: parentId }),
          },
        ),
      ),
    remove: (teamId: string, kind: "file" | "folder", id: string) =>
      guarded(() =>
        options.request<void>(
          teamPath(teamId) + (kind === "folder" ? "/folders/" : "/files/") + encodeURIComponent(id),
          { method: "DELETE" },
        ),
      ),
    upload: (
      teamId: string,
      folderId: string,
      uploadId: string,
      filePath: string,
      name: string,
      mime: string,
      onProgress?: (loaded: number, total: number) => void,
    ) => {
      const search = new URLSearchParams({
        upload_id: uploadId,
        name,
        mime: mime || "application/octet-stream",
      });
      if (folderId) search.set("folder_id", folderId);
      return guarded(() =>
        options.upload<TeamUploadRaw>(teamPath(teamId) + "/files?" + search.toString(), filePath, onProgress),
      );
    },
    download: (teamId: string, fileId: string) =>
      guarded(() =>
        options.binary(teamPath(teamId) + "/files/" + encodeURIComponent(fileId) + "/download"),
      ),
  };
}

export type LibraryTeamService = ReturnType<typeof createLibraryTeamService>;
