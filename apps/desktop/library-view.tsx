import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import FileViewer, { setDefaultFullAssetBaseUrl } from "@file-viewer/react-full";
import type { MaterialPick } from "../../packages/contracts";
import { artifactLibraryRoot } from "../../packages/contracts/library";
import type {
  LibraryEntry,
  LibraryFileBytes,
  LibraryFolder,
  LibraryList,
  LibraryTeam,
  LibraryTeamFolder,
  LibraryTeamMember,
  LibraryTeamRole,
  LibraryTeamUploadPick,
  LibraryTeamView,
} from "../../packages/contracts/library";
import { friendlyError, useFeedback } from "./feedback";
import "./library.css";

setDefaultFullAssetBaseUrl("./file-viewer/");

const api = window.desk.library;
const personalPrefix = "library:personal:";
const artifactStates = { pending: "待保存", saved: "已保存", failed: "保存失败" };

type Source = "personal" | "artifacts" | "recent" | "favorites" | "team";
type DialogKind =
  | "folder"
  | "rename"
  | "move"
  | "delete"
  | "createTeam"
  | "teamFolder"
  | "teamRename"
  | "teamMove"
  | "teamRemove"
  | "share";

type UploadTask = {
  uploadId: string;
  token: string;
  name: string;
  size: number;
  teamId: string;
  folderId: string;
  status: "waiting" | "uploading" | "done" | "failed";
  loaded: number;
  error: string;
};

function lastSegment(value: string) {
  const parts = String(value || "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || value;
}

function personalId(ref: string) {
  return ref.startsWith(personalPrefix) ? ref.slice(personalPrefix.length) : "";
}

function sizeText(size: number) {
  if (!size) return "—";
  if (size >= 1024 * 1024 * 1024) return (size / 1024 / 1024 / 1024).toFixed(1) + " GB";
  if (size >= 1024 * 1024) return (size / 1024 / 1024).toFixed(1) + " MB";
  return Math.max(1, Math.ceil(size / 1024)) + " KB";
}

function dateText(value: number) {
  if (!value) return "—";
  const date = new Date(value);
  return (date.getMonth() + 1) + "月" + date.getDate() + "日 " + String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}

function entrySourceLabel(entry: LibraryEntry) {
  return entry.source === "personal"
    ? "个人资料"
    : entry.source === "team"
      ? (entry.teamName || "团队资料")
      : "本地产物";
}

function teamRefParts(ref: string) {
  const parts = ref.split(":");
  if (parts[0] !== "library" || parts.length !== 4) return undefined;
  if (parts[1] === "team") return { kind: "file" as const, teamId: parts[2], itemId: parts[3] };
  if (parts[1] === "team-folder")
    return { kind: "folder" as const, teamId: parts[2], itemId: parts[3] };
  return undefined;
}

type FileKind = "folder" | "doc" | "sheet" | "slides" | "code" | "other";

function fileKind(entry: LibraryEntry): FileKind {
  if (entry.kind === "folder") return "folder";
  const hint = (entry.name + " " + entry.detail).toLowerCase();
  if (/\.(xlsx|csv)\b/.test(hint) || /\b(xlsx|csv)\b/.test(hint)) return "sheet";
  if (/\.(pptx|ppt)\b/.test(hint) || /\b(pptx|ppt)\b/.test(hint)) return "slides";
  if (/\.(html|htm)\b/.test(hint)) return "code";
  if (/\.(docx|doc|md|txt|pdf)\b/.test(hint) || /\b(docx|pdf|md|txt)\b/.test(hint)) return "doc";
  return "other";
}

function FileGlyph({ kind }: { kind: FileKind }) {
  const paths: Record<FileKind, ReactNode> = {
    folder: <path d="M3 7h6l2 2h10v10H3z" />,
    doc: (
      <>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5M8 13h8M8 17h5" />
      </>
    ),
    sheet: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
        <path d="M3.5 9.5h17M9 9.5v10" />
      </>
    ),
    slides: (
      <>
        <rect x="3.5" y="4.5" width="17" height="11" rx="2" />
        <path d="M12 15.5V20M8 20h8" />
      </>
    ),
    code: <path d="m9 7-5 5 5 5M15 7l5 5-5 5" />,
    other: (
      <>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
      </>
    ),
  };
  return (
    <svg className="lib-type-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
  );
}

function MonitorGlyph() {
  return (
    <svg className="lib-tree-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="12" rx="2" />
      <path d="M12 16.5V20M9 20.5h6" />
    </svg>
  );
}

function PersonGlyph() {
  return (
    <svg className="lib-tree-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5.5 20c0-3.6 2.9-6.2 6.5-6.2s6.5 2.6 6.5 6.2" />
    </svg>
  );
}

function TeamGlyph() {
  return (
    <svg className="lib-tree-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="8.5" r="3.1" />
      <path d="M3.5 19.5c0-3.1 2.5-5.3 5.5-5.3s5.5 2.2 5.5 5.3" />
      <path d="M15.5 5.8a3.1 3.1 0 0 1 0 5.9M17.5 14.6c1.9.6 3 2.3 3 4.4" />
    </svg>
  );
}

function TreeChevron({ open }: { open: boolean }) {
  return (
    <svg className="lib-tree-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={open ? "M6 9l6 6 6-6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}

function highlight(name: string, query: string): ReactNode {
  const keyword = query.trim();
  if (!keyword) return name;
  const index = name.toLowerCase().indexOf(keyword.toLowerCase());
  if (index < 0) return name;
  return (
    <>
      {name.slice(0, index)}
      <mark>{name.slice(index, index + keyword.length)}</mark>
      {name.slice(index + keyword.length)}
    </>
  );
}

function folderDepth(folders: LibraryFolder[], id: string) {
  let depth = 0,
    cursor = folders.find((item) => item.id === id);
  const seen = new Set<string>();
  while (cursor?.parent && !seen.has(cursor.parent)) {
    seen.add(cursor.parent);
    depth++;
    cursor = folders.find((item) => item.id === cursor!.parent);
  }
  return depth;
}

function teamFolderDepth(folders: LibraryTeamFolder[], id: string) {
  let depth = 0,
    cursor = folders.find((item) => item.id === id);
  const seen = new Set<string>();
  while (cursor?.parentId && !seen.has(cursor.parentId)) {
    seen.add(cursor.parentId);
    depth++;
    cursor = folders.find((item) => item.id === cursor!.parentId);
  }
  return depth;
}

function emptyCopy(source: Source, searching: boolean) {
  if (searching) return ["没有找到匹配的资料", "换个关键词，或清除搜索回到当前目录。"];
  if (source === "personal") return ["这个文件夹还是空的", "上传文件或新建文件夹，开始整理资料。"];
  if (source === "artifacts") return ["这台电脑还没有任务产出", "任务生成并保存到本机后，会出现在这里。"];
  if (source === "team") return ["这个团队还没有资料", "上传文件或新建文件夹，开始整理团队资料。"];
  if (source === "recent") return ["还没有最近打开的文件", "打开任意资料后，它的引用会出现在这里。"];
  return ["这里还没有收藏", "在文件更多菜单中选择「收藏」。"];
}

export function LibraryView(props: {
  mode?: "page" | "picker";
  accountKey?: string;
  signedIn?: boolean;
  onLogin?: () => void;
  onOpenTask?: (session: string) => Promise<void>;
  onPick?: (files: MaterialPick[]) => void;
  onClose?: () => void;
}) {
  const picker = props.mode === "picker";
  const { notify } = useFeedback();
  const [source, setSource] = useState<Source>(props.mode === "picker" ? "recent" : "personal");
  const [pickerTab, setPickerTab] = useState<"recent" | "personal" | "team">("recent");
  const browseArtifacts = source === "artifacts" && !picker;
  const [parent, setParent] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [artifactVersion, setArtifactVersion] = useState(0);
  const [list, setList] = useState<LibraryList>({ entries: [], breadcrumbs: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [selected, setSelected] = useState<LibraryEntry | null>(null);
  const [preview, setPreview] = useState<LibraryFileBytes | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  // 资料来源树的宽度，支持拖动右侧分隔线调整
  const [treeWidth, setTreeWidth] = useState(266);
  const [menu, setMenu] = useState<{ entry: LibraryEntry; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; entry?: LibraryEntry } | null>(null);
  const [dialogName, setDialogName] = useState("");
  const [dialogMove, setDialogMove] = useState("");
  const [movePickerOpen, setMovePickerOpen] = useState(false);
  const [sharePicker, setSharePicker] = useState<"team" | "folder" | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [dialogBusy, setDialogBusy] = useState(false);
  const [picked, setPicked] = useState<Map<string, LibraryEntry>>(new Map());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [artifactDirs, setArtifactDirs] = useState<LibraryEntry[]>([]);
  const artifactsOpen = !collapsed.has("root:artifacts");
  const personalOpen = !collapsed.has("root:personal");
  const [teams, setTeams] = useState<LibraryTeam[]>([]);
  const [teamsLoading, setTeamsLoading] = useState(false);
  const [teamsError, setTeamsError] = useState("");
  const [teamVersion, setTeamVersion] = useState(0);
  const [teamId, setTeamId] = useState("");
  const [teamFolderId, setTeamFolderId] = useState("");
  const [teamView, setTeamView] = useState<LibraryTeamView | null>(null);
  const [teamMembersOpen, setTeamMembersOpen] = useState(false);
  const [teamMembers, setTeamMembers] = useState<LibraryTeamMember[]>([]);
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState<LibraryTeamRole>("viewer");
  const [memberError, setMemberError] = useState("");
  const [memberBusy, setMemberBusy] = useState(false);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [shareTeamId, setShareTeamId] = useState("");
  const [shareFolderId, setShareFolderId] = useState("");
  const [shareFolders, setShareFolders] = useState<LibraryTeamFolder[]>([]);
  const [shareUploadId, setShareUploadId] = useState("");

  const refresh = () => setVersion((value) => value + 1);
  const searching = Boolean(query.trim());
  const pickedFiles = useMemo(() => [...picked.values()], [picked]);
  const visibleEntries = useMemo(
    () => (picker ? list.entries.filter((entry) => entry.kind !== "folder" &&
      !(entry.source === "artifact" && (entry.artifactFormat === "pptx" ||
        !entry.artifactFormat && /\bPPTX\b/i.test(entry.detail)))) : list.entries),
    [picker, list.entries],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      void (async () => {
        try {
          if (picker) {
            if (pickerTab === "team" && props.signedIn) {
              const value = await api.pickTeam(query.trim());
              if (alive) setList(value);
            } else if (pickerTab === "team") {
              if (alive) setList({ entries: [], breadcrumbs: [] });
            } else {
              const value = await api.list(
                pickerTab === "personal"
                  ? { source: "personal", flat: true, query: query.trim() }
                  : { source: "recent", query: query.trim() },
              );
              if (alive) setList(value);
            }
            return;
          }
          if (source === "team") {
            if (!teamId) {
              if (alive) {
                setTeamView(null);
                setList({ entries: [], breadcrumbs: [] });
              }
              return;
            }
            const value = await api.teamItems(teamId, teamFolderId, query.trim());
            if (alive) {
              setTeamView(value);
              setList({ entries: value.items, breadcrumbs: value.breadcrumbs });
            }
          } else {
            const value = await api.list({
              source,
              parent: source === "personal" ? parent : undefined,
              artifactFolder: browseArtifacts ? parent ?? artifactLibraryRoot : undefined,
              query: query.trim(),
            });
            if (alive) setList(value);
          }
        } catch (cause) {
          if (alive) {
            setList({ entries: [], breadcrumbs: [] });
            setError(friendlyError(cause, "资料读取失败，请重试"));
          }
        } finally {
          if (alive) setLoading(false);
        }
      })();
    }, query.trim() ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [source, parent, query, version, artifactVersion, teamId, teamFolderId, browseArtifacts, props.accountKey, picker, pickerTab, props.signedIn]);

  useEffect(() => {
    if (!browseArtifacts) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.desk.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setArtifactVersion(value => value + 1), 350);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [browseArtifacts]);

  useEffect(() => {
    void api.folders().then(setFolders).catch(() => undefined);
  }, [version]);

  useEffect(() => {
    if (picker || !artifactsOpen) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void api
        .list({ source: "artifacts", artifactFolder: artifactLibraryRoot })
        .then((value) => {
          if (alive) setArtifactDirs(value.entries.filter((entry) => entry.kind === "folder"));
        })
        .catch(() => undefined);
    };
    const unsubscribe = window.desk.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(load, 350);
    });
    load();
    return () => {
      alive = false;
      unsubscribe();
      clearTimeout(timer);
    };
  }, [picker, artifactsOpen]);

  useEffect(() => {
    if (!props.signedIn) {
      setTeams([]);
      setTeamsError("");
      setTeamsLoading(false);
      setTeamId("");
      setTeamView(null);
      setTeamFolderId("");
      return;
    }
    let alive = true;
    setTeamsLoading(true);
    setTeamsError("");
    void api
      .teams()
      .then((items) => {
        if (!alive) return;
        setTeams(items);
        setTeamId((current) => {
          if (items.some((item) => item.id === current)) return current;
          setTeamView(null);
          setTeamFolderId("");
          if (source === "team") setSource("personal");
          return items[0]?.id || "";
        });
      })
      .catch((cause) => {
        if (alive) setTeamsError(friendlyError(cause, "团队列表加载失败，请重试"));
      })
      .finally(() => {
        if (alive) setTeamsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [props.signedIn, props.accountKey, teamVersion]);

  useEffect(() => {
    const off = api.onTeamUploadProgress((progress) => {
      setUploads((current) =>
        current.map((task) =>
          task.uploadId === progress.uploadId
            ? {
                ...task,
                loaded: progress.loaded,
                size: progress.total || task.size,
                status: task.status === "waiting" ? "uploading" : task.status,
              }
            : task,
        ),
      );
    });
    return off;
  }, []);

  useEffect(() => {
    const off = api.onTeamAccessLost(() => {
      setTeams([]);
      setTeamId("");
      setTeamView(null);
      setTeamFolderId("");
      setTeamMembers([]);
      setTeamMembersOpen(false);
      setUploads([]);
      setSource((current) => (current === "team" ? "personal" : current));
      setSelected((current) => (current?.source === "team" ? null : current));
      setPreview(null);
      setPreviewError("");
      setTeamsError("团队资料访问权限已失效，请重新登录或联系管理员");
      notify("团队资料访问权限已失效，请重新登录或选择团队", "error");
    });
    return off;
  }, [notify]);

  useEffect(() => {
    setTeams([]);
    setTeamsError("");
    setTeamId("");
    setTeamView(null);
    setTeamFolderId("");
    setTeamMembersOpen(false);
    setUploads([]);
    setSelected((current) => (current?.source === "team" ? null : current));
    setPreview(null);
    setPreviewError("");
    setSource((current) => (current === "team" ? "personal" : current));
  }, [props.accountKey]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element)?.closest(".lib-menu")) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  useEffect(() => {
    if (!dialog) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (movePickerOpen) {
        setMovePickerOpen(false);
        return;
      }
      if (sharePicker) {
        setSharePicker(null);
        return;
      }
      if (!dialogBusy) setDialog(null);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [dialog, dialogBusy, movePickerOpen, sharePicker]);

  useEffect(() => {
    if (!sharePicker) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element)?.closest(".lib-move-select")) setSharePicker(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [sharePicker]);

  useEffect(() => {
    if (!picker) setPicked(new Map());
  }, [picker]);

  function resetView() {
    setParent(null);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setMenu(null);
    setDialog(null);
  }

  function selectSource(next: Source) {
    setSource(next);
    setUploads([]);
    resetView();
    refresh();
  }

  function selectRoot(next: "artifacts" | "personal") {
    const open = next === "artifacts" ? artifactsOpen : personalOpen;
    if (!open) toggleCollapsed(next === "artifacts" ? "root:artifacts" : "root:personal");
    selectSource(next);
  }

  function selectTeamExpanded(team: LibraryTeam) {
    setCollapsed((current) => {
      const key = "team-root:" + team.id;
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    selectTeam(team);
  }

  function toggleTeam(team: LibraryTeam) {
    if (source === "team" && teamId === team.id) {
      toggleCollapsed("team-root:" + team.id);
      return;
    }
    selectTeamExpanded(team);
  }

  function toggleCollapsed(key: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function openPersonalFolder(folder: LibraryFolder) {
    setSource("personal");
    setParent(folder.id);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    refresh();
  }

  function openArtifactFolder(entry: LibraryEntry) {
    setSource("artifacts");
    setUploads([]);
    setParent(entry.ref);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setMenu(null);
    refresh();
  }

  function selectTeam(team: LibraryTeam) {
    setSource("team");
    setTeamId(team.id);
    setTeamFolderId("");
    setUploads([]);
    setParent(null);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    refresh();
  }

  function openTeamFolder(folderId: string) {
    setSource("team");
    setTeamFolderId(folderId);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    refresh();
  }

  function openEntry(entry: LibraryEntry) {
    setMenu(null);
    if (entry.source === "team") {
      const parts = teamRefParts(entry.ref);
      const targetTeam = entry.teamId || parts?.teamId || teamId;
      const targetItem = entry.teamItemId || parts?.itemId || "";
      if (!targetTeam || !targetItem) return;
      if (entry.kind === "folder") {
        setSource("team");
        setTeamId(targetTeam);
        openTeamFolder(targetItem);
        return;
      }
      if (searching) setQuery("");
      setSelected(entry);
      setPreview(null);
      setPreviewError("");
      void loadTeamPreview(targetTeam, targetItem, entry.name);
      return;
    }
    if (entry.kind === "folder") {
      if (entry.source === "artifact") {
        goCrumb(entry.ref);
        return;
      }
      if (entry.source === "personal") {
        setSource("personal");
        setParent(personalId(entry.ref));
        setQuery("");
        setSelected(null);
        setPreview(null);
        setPreviewError("");
        refresh();
      }
      return;
    }
    if (searching) setQuery("");
    setSelected(entry);
    setPreview(null);
    setPreviewError("");
    void loadPreview(entry);
  }

  async function loadPreview(entry: LibraryEntry) {
    setPreviewBusy(true);
    setPreviewError("");
    try {
      setPreview(await api.bytes(entry.ref));
    } catch (cause) {
      setPreview(null);
      setPreviewError(friendlyError(cause, "预览失败，请重试或用默认应用打开"));
    } finally {
      setPreviewBusy(false);
    }
  }

  async function loadTeamPreview(targetTeam: string, fileId: string, name: string) {
    setPreviewBusy(true);
    setPreviewError("");
    try {
      setPreview(await api.teamBytes(targetTeam, fileId, name));
    } catch (cause) {
      setPreview(null);
      setPreviewError(friendlyError(cause, "预览失败，请重试或下载后查看"));
    } finally {
      setPreviewBusy(false);
    }
  }

  function togglePick(entry: LibraryEntry) {
    setPicked((current) => {
      const next = new Map(current);
      if (next.has(entry.ref)) next.delete(entry.ref);
      else if (next.size < 20) next.set(entry.ref, entry);
      return next;
    });
  }

  async function toggleFavorite(entry: LibraryEntry) {
    try {
      await api.favorite(entry.ref, !entry.favorite);
      setSelected((current) =>
        current && current.ref === entry.ref ? { ...current, favorite: !entry.favorite } : current,
      );
      refresh();
    } catch (cause) {
      notify(friendlyError(cause, "收藏操作失败，请重试"), "error");
    }
  }

  async function openArtifactTask(entry: LibraryEntry) {
    setMenu(null);
    try {
      const session = await api.artifactSession(entry.ref);
      await props.onOpenTask?.(session);
    } catch (cause) {
      notify(friendlyError(cause, "暂时无法打开来源任务"), "error");
    }
  }

  async function revealEntry(entry: LibraryEntry) {
    setMenu(null);
    try {
      if (entry.source === "artifact") await api.revealArtifact(entry.ref);
      else await api.reveal(entry.ref);
    } catch (cause) {
      notify(friendlyError(cause, "暂时无法在文件资源管理器中显示"), "error");
    }
  }

  async function openDefault(entry: LibraryEntry) {
    try {
      if (entry.source === "team") {
        const parts = teamRefParts(entry.ref);
        const targetTeam = entry.teamId || parts?.teamId;
        const targetItem = entry.teamItemId || parts?.itemId;
        if (!targetTeam || !targetItem) throw Error("团队文件引用已失效");
        await api.teamOpen(targetTeam, targetItem, entry.name);
      } else {
        await api.open(entry.ref);
      }
    } catch (cause) {
      notify(friendlyError(cause, "无法打开文件"), "error");
    }
  }

  async function downloadTeam(entry: LibraryEntry) {
    const parts = teamRefParts(entry.ref);
    const targetTeam = entry.teamId || parts?.teamId;
    const targetItem = entry.teamItemId || parts?.itemId;
    if (!targetTeam || !targetItem) return;
    try {
      await api.teamDownload(targetTeam, targetItem, entry.name);
    } catch (cause) {
      notify(friendlyError(cause, "下载失败，请重试"), "error");
    }
  }

  function openMenu(event: ReactMouseEvent<HTMLButtonElement>, entry: LibraryEntry) {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 184;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 220);
    setMenu({ entry, x: left, y: top });
  }

  useEffect(() => {
    if (!movePickerOpen) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element)?.closest(".lib-move-select")) setMovePickerOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [movePickerOpen]);

  function startDialog(kind: DialogKind, entry?: LibraryEntry) {
    setMenu(null);
    setDialogError("");
    setDialog({ kind, entry });
    setDialogName(entry?.name ?? "");
    setDialogMove("");
    setMovePickerOpen(false);
    setSharePicker(null);
  }

  async function submitDialog() {
    if (!dialog || dialogBusy) return;
    setDialogBusy(true);
    setDialogError("");
    try {
      if (dialog.kind === "folder") {
        await api.createFolder(parent, dialogName.trim());
        notify("已创建");
      } else if (dialog.kind === "rename" && dialog.entry) {
        await api.rename(dialog.entry.ref, dialogName.trim());
        notify("已保存");
      } else if (dialog.kind === "move" && dialog.entry) {
        await api.move(dialog.entry.ref, dialogMove || null);
        notify("已移动");
      } else if (dialog.kind === "delete" && dialog.entry) {
        await api.delete(dialog.entry.ref);
        if (selected?.ref === dialog.entry.ref) {
          setSelected(null);
          setPreview(null);
          setPreviewError("");
        }
        setPicked((current) => {
          const next = new Map(current);
          next.delete(dialog.entry!.ref);
          return next;
        });
        notify("已删除");
      } else if (dialog.kind === "createTeam") {
        const team = await api.createTeam(dialogName.trim());
        setTeamVersion((value) => value + 1);
        setTeams((current) => [...current, team]);
        setSource("team");
        setTeamId(team.id);
        setTeamFolderId("");
        setSelected(null);
        setPreview(null);
        setPreviewError("");
        notify("已创建团队空间");
      } else if (dialog.kind === "teamFolder") {
        await api.teamCreateFolder(teamId, teamFolderId, dialogName.trim());
        notify("已创建");
      } else if (dialog.kind === "teamRename" && dialog.entry) {
        const parts = teamRefParts(dialog.entry.ref);
        await api.teamRename(
          dialog.entry.teamId || parts?.teamId || teamId,
          dialog.entry.teamItemKind || parts?.kind || "file",
          dialog.entry.teamItemId || parts?.itemId || "",
          dialogName.trim(),
        );
        if (selected?.ref === dialog.entry.ref) setSelected(null);
        notify("已保存");
      } else if (dialog.kind === "teamMove" && dialog.entry) {
        const parts = teamRefParts(dialog.entry.ref);
        await api.teamMove(
          dialog.entry.teamId || parts?.teamId || teamId,
          dialog.entry.teamItemKind || parts?.kind || "file",
          dialog.entry.teamItemId || parts?.itemId || "",
          dialogMove,
        );
        if (selected?.ref === dialog.entry.ref) setSelected(null);
        notify("已移动");
      } else if (dialog.kind === "teamRemove" && dialog.entry) {
        const parts = teamRefParts(dialog.entry.ref);
        await api.teamRemove(
          dialog.entry.teamId || parts?.teamId || teamId,
          dialog.entry.teamItemKind || parts?.kind || "file",
          dialog.entry.teamItemId || parts?.itemId || "",
        );
        if (selected?.ref === dialog.entry.ref) {
          setSelected(null);
          setPreview(null);
          setPreviewError("");
        }
        notify("已移除");
      } else if (dialog.kind === "share" && dialog.entry) {
        if (!shareTeamId) throw Error("请选择目标团队");
        await api.teamShare(
          dialog.entry.ref,
          shareTeamId,
          shareFolderId,
          shareUploadId || crypto.randomUUID(),
          dialog.entry.name,
        );
        setShareUploadId("");
        notify("已共享到团队资料");
      }
      setDialog(null);
      refresh();
    } catch (cause) {
      setDialogError(friendlyError(cause, "操作失败，请重试"));
    } finally {
      setDialogBusy(false);
    }
  }

  async function importFiles() {
    try {
      const result = await api.import(parent);
      if (result.imported.length) refresh();
      if (!result.imported.length && !result.failed.length) return;
      const summary =
        "成功 " + result.imported.length + " 份" +
        (result.failed.length
          ? "，失败 " + result.failed.length + " 份：" +
            result.failed.slice(0, 3).map((item) => item.name + "（" + item.reason + "）").join("；")
          : "");
      notify(summary, result.failed.length ? "error" : "success");
    } catch (cause) {
      notify(friendlyError(cause, "上传失败，请重试"), "error");
    }
  }

  async function loadShareFolders(targetTeam: string) {
    try {
      const value = await api.teamItems(targetTeam, "");
      setShareFolders(value.folders);
    } catch {
      setShareFolders([]);
    }
  }

  function startShare(entry: LibraryEntry) {
    const target = teams.find((team) => team.role === "admin" || team.role === "editor");
    if (!target) {
      notify("还没有可写入的团队资料，请先创建团队或联系管理员", "error");
      return;
    }
    setMenu(null);
    setDialogError("");
    setDialog({ kind: "share", entry });
    setShareTeamId(target.id);
    setShareFolderId("");
    setShareUploadId(crypto.randomUUID());
    void loadShareFolders(target.id);
  }

  function startTeamFolder() {
    setDialogError("");
    setDialog({ kind: "teamFolder" });
    setDialogName("");
    setDialogMove("");
  }

  async function openTeamMembers() {
    if (!teamId) return;
    setTeamMembersOpen(true);
    setMemberError("");
    setMemberBusy(true);
    try {
      setTeamMembers(await api.teamMembers(teamId));
    } catch (cause) {
      setMemberError(friendlyError(cause, "成员列表加载失败"));
    } finally {
      setMemberBusy(false);
    }
  }

  async function addTeamMember() {
    if (!teamId || !memberName.trim() || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.setTeamMember(teamId, memberName.trim(), memberRole);
      setMemberName("");
      setTeamMembers(await api.teamMembers(teamId));
      setTeamVersion((value) => value + 1);
      refresh();
      notify("成员已保存");
    } catch (cause) {
      setMemberError(friendlyError(cause, "成员保存失败"));
    } finally {
      setMemberBusy(false);
    }
  }

  async function changeTeamMember(member: LibraryTeamMember, role: LibraryTeamRole) {
    if (!teamId || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.setTeamMember(teamId, member.username, role);
      setTeamMembers(await api.teamMembers(teamId));
      setTeamVersion((value) => value + 1);
      refresh();
      notify("成员角色已更新");
    } catch (cause) {
      setMemberError(friendlyError(cause, "成员角色更新失败"));
    } finally {
      setMemberBusy(false);
    }
  }

  async function removeTeamMember(member: LibraryTeamMember) {
    if (!teamId || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.removeTeamMember(teamId, member.id);
      setTeamMembers(await api.teamMembers(teamId));
      setTeamVersion((value) => value + 1);
      refresh();
      notify("成员已移除");
    } catch (cause) {
      setMemberError(friendlyError(cause, "成员移除失败"));
    } finally {
      setMemberBusy(false);
    }
  }

  async function runTeamUpload(task: UploadTask) {
    setUploads((current) =>
      current.map((item) =>
        item.uploadId === task.uploadId
          ? { ...item, status: "uploading", error: "", loaded: 0 }
          : item,
      ),
    );
    try {
      await api.teamUpload(task.teamId, task.folderId, task.uploadId, task.token, task.name);
      setUploads((current) =>
        current.map((item) =>
          item.uploadId === task.uploadId
            ? { ...item, status: "done", loaded: item.size }
            : item,
        ),
      );
      notify("已上传 " + task.name);
      refresh();
    } catch (cause) {
      setUploads((current) =>
        current.map((item) =>
          item.uploadId === task.uploadId
            ? { ...item, status: "failed", error: friendlyError(cause, "上传失败，请重试") }
            : item,
        ),
      );
    }
  }

  async function pickTeamUploads() {
    if (!teamView || !["admin", "editor"].includes(teamView.role)) return;
    try {
      const picks: LibraryTeamUploadPick[] = await api.teamPickFiles();
      if (!picks.length) return;
      const tasks: UploadTask[] = picks.map((pick) => ({
        uploadId: crypto.randomUUID(),
        token: pick.token,
        name: pick.name,
        size: pick.size,
        teamId,
        folderId: teamFolderId,
        status: "waiting",
        loaded: 0,
        error: "",
      }));
      setUploads((current) => [...current, ...tasks]);
      for (const task of tasks) await runTeamUpload(task);
    } catch (cause) {
      notify(friendlyError(cause, "选择上传文件失败"), "error");
    }
  }

  function goCrumb(id: string) {
    if (id === "__search" || id === "__current") return;
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setMenu(null);
    if (source === "personal" || browseArtifacts) {
      setParent(id || null);
      setQuery("");
      refresh();
      return;
    }
    if (source === "team") {
      setTeamFolderId(id || "");
      setQuery("");
      refresh();
    }
  }

  function renderFolderTree(parentId: string | null, depth: number): ReactNode {
    return folders
      .filter((folder) => folder.parent === parentId)
      .map((folder) => (
        (() => {
          const hasChildren = folders.some((item) => item.parent === folder.id);
          const open = !collapsed.has(folder.id);
          return (
            <div key={folder.id}>
              <div className="lib-tree-row" style={{ paddingLeft: 22 + depth * 14 }}>
                {hasChildren ? (
                  <button
                    type="button"
                    className="lib-tree-tw"
                    aria-label={(open ? "收起 " : "展开 ") + folder.name}
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(folder.id)) next.delete(folder.id);
                        else next.add(folder.id);
                        return next;
                      })
                    }
                  >
                    <TreeChevron open={open} />
                  </button>
                ) : (
                  <span className="lib-tree-tw" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className={"lib-tree-item" + (source === "personal" && parent === folder.id ? " active" : "")}
                  onClick={() => openPersonalFolder(folder)}
                >
                  <span className="lib-ftype folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                  <span title={folder.name}>{folder.name}</span>
                </button>
              </div>
              {open && renderFolderTree(folder.id, depth + 1)}
            </div>
          );
        })()
      ));
  }

  function renderTeamFolderTree(parentId: string, depth: number): ReactNode {
    const teamFolders = teamView?.folders ?? [];
    return teamFolders
      .filter((folder) => folder.parentId === parentId)
      .map((folder) => {
        const hasChildren = teamFolders.some((item) => item.parentId === folder.id);
        const key = "team:" + folder.id;
        const open = !collapsed.has(key);
        return (
          <div key={folder.id}>
            <div className="lib-tree-row" style={{ paddingLeft: 22 + depth * 14 }}>
              {hasChildren ? (
                <button
                  type="button"
                  className="lib-tree-tw"
                  aria-label={(open ? "收起 " : "展开 ") + folder.name}
                  onClick={() =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    })
                  }
                >
                  <TreeChevron open={open} />
                </button>
              ) : (
                <span className="lib-tree-tw" aria-hidden="true" />
              )}
              <button
                type="button"
                className={"lib-tree-item" + (source === "team" && teamFolderId === folder.id ? " active" : "")}
                onClick={() => openTeamFolder(folder.id)}
              >
                <span className="lib-ftype folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                <span>{folder.name}</span>
              </button>
            </div>
            {open && renderTeamFolderTree(folder.id, depth + 1)}
          </div>
        );
      });
  }

  const crumbs = useMemo(() => {
    const base = list.breadcrumbs;
    if (searching) return [...(browseArtifacts ? base : base.slice(0, 1)), { id: "__search", name: "搜索结果" }];
    if (selected) return [...base, { id: "__current", name: selected.name }];
    return base;
  }, [list.breadcrumbs, searching, selected, browseArtifacts]);

  const empty = browseArtifacts && parent && !searching
    ? ["此目录还没有本地产物", "任务的文件成果保存后会出现在这里。"]
    : emptyCopy(source, searching);
  const searchPlaceholder =
    source === "personal" ? "搜索当前文件夹"
      : source === "artifacts" ? (parent ? "搜索此目录中的文件" : "搜索文件、任务或计划")
        : source === "team" ? "搜索当前文件夹"
          : "搜索当前列表";
  const selectedTeam = teams.find((team) => team.id === teamId);
  const teamRole = teamView?.role ?? selectedTeam?.role;
  const canTeamWrite = teamRole === "admin" || teamRole === "editor";
  const canTeamAdmin = teamRole === "admin";
  const readonly = selected?.source === "artifact" || selected?.source === "team";
  const viewerBuffer = useMemo(() => {
    if (!preview) return null;
    const view = preview.buffer instanceof Uint8Array ? preview.buffer : new Uint8Array(preview.buffer);
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }, [preview]);
  // 拖动资料来源树右侧的分隔线，向右拖动可看全被省略的任务名
  function beginTreeResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = treeWidth;
    const move = (e: PointerEvent) => {
      setTreeWidth(Math.min(560, Math.max(200, Math.round(startWidth + e.clientX - startX))));
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-lib-tree");
    };
    document.body.classList.add("resizing-lib-tree");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }
  const moveEntry =
    dialog?.kind === "move" || dialog?.kind === "teamMove" ? dialog.entry : undefined;
  const moveIsTeam = dialog?.kind === "teamMove";
  const moveRootLabel = moveIsTeam ? "团队根目录" : "个人资料根目录";
  const moveRootAllowed = Boolean(moveEntry?.parent);
  const moveFolders = useMemo(() => {
    if (!moveEntry) return [];
    const isTeam = dialog?.kind === "teamMove";
    const teamFolders = teamView?.folders ?? [];
    const source = isTeam
      ? teamFolders.map((folder) => ({ id: folder.id, name: folder.name, depth: teamFolderDepth(teamFolders, folder.id) }))
      : folders.map((folder) => ({ id: folder.id, name: folder.name, depth: folderDepth(folders, folder.id) }));
    const banned = new Set<string>();
    if (moveEntry.parent) banned.add(moveEntry.parent);
    if (moveEntry.kind === "folder") {
      const self = isTeam ? (moveEntry.teamItemId || "") : personalId(moveEntry.ref);
      const childrenOf = isTeam
        ? (id: string) => teamFolders.filter((folder) => folder.parentId === id).map((folder) => folder.id)
        : (id: string) => folders.filter((folder) => folder.parent === id).map((folder) => folder.id);
      const pending = self ? [self] : [];
      if (self) banned.add(self);
      while (pending.length) {
        for (const child of childrenOf(pending.pop()!)) {
          if (banned.has(child)) continue;
          banned.add(child);
          pending.push(child);
        }
      }
    }
    return source.filter((folder) => !banned.has(folder.id));
  }, [dialog?.kind, moveEntry, folders, teamView]);
  const moveSelectedName = dialogMove
    ? moveFolders.find((folder) => folder.id === dialogMove)?.name ?? ""
    : moveRootAllowed ? moveRootLabel : "";
  const moveIncomplete =
    (dialog?.kind === "move" || dialog?.kind === "teamMove") && !dialogMove && !moveRootAllowed;
  const shareTeams = teams.filter((team) => team.role === "admin" || team.role === "editor");
  const shareTeamName = shareTeams.find((team) => team.id === shareTeamId)?.name ?? "";
  const shareFolderName = shareFolderId
    ? shareFolders.find((folder) => folder.id === shareFolderId)?.name ?? ""
    : "团队根目录";
  const listHead = (
    <div
      className={
        "lib-list-head" +
        (source === "recent" || source === "favorites" ? " refs" : "") +
        (source === "team" ? " team" : "") +
        (picker ? " picking" : "")
      }
    >
      {picker && <span />}
      <span>名称</span>
      <span>
        {source === "team"
          ? "所有者 / 文件夹权限"
          : source === "recent" || source === "favorites" ? "来源位置" : "修改时间"}
      </span>
      <span>
        {source === "team"
          ? "修改时间"
          : source === "recent" ? "打开时间" : source === "favorites" ? "收藏时间" : browseArtifacts ? "大小 / 状态" : "大小"}
      </span>
      <span />
    </div>
  );

  function pickerSource(entry: LibraryEntry) {
    if (pickerTab === "personal") return entry.detail || "我的文档";
    if (pickerTab === "team") return entry.detail || entry.teamName || "团队空间";
    if (entry.source === "personal") return "我的文档";
    if (entry.source === "team") return entry.detail || entry.teamName || "团队空间";
    return entrySourceLabel(entry);
  }

  if (picker) {
    const tabs = [
      { id: "recent" as const, label: "最近" },
      { id: "personal" as const, label: "我的文档" },
      { id: "team" as const, label: "团队空间" },
    ];
    const empty =
      pickerTab === "team" && !props.signedIn ? "登录后可选择团队空间文件"
        : query.trim() ? "没有找到匹配的资料"
          : pickerTab === "team" ? "团队空间还没有文件"
            : "还没有可选择的文件";
    return (
      <section className="library-page picker">
        <header className="lib-picker-head">
          <h1>从资料库中选择</h1>
          <button type="button" className="lib-picker-close" aria-label="关闭" onClick={props.onClose}>×</button>
        </header>
        <div className="lib-picker-tabs" role="tablist" aria-label="资料来源">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={pickerTab === tab.id}
              className={"lib-picker-tab" + (pickerTab === tab.id ? " active" : "")}
              onClick={() => {
                if (pickerTab === tab.id) return;
                setPickerTab(tab.id);
                setQuery("");
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <label className="lib-picker-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="text"
            value={query}
            maxLength={100}
            placeholder="搜索当前列表"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="lib-picker-table">
          <div className="lib-picker-headrow">
            <span />
            <span>文件名称</span>
            <span>来源位置</span>
          </div>
          {error && !loading ? (
            <div className="lib-picker-note error">{error}</div>
          ) : loading ? (
            <div className="lib-picker-note">正在读取文件…</div>
          ) : visibleEntries.length === 0 ? (
            <div className="lib-picker-note">{empty}</div>
          ) : (
            visibleEntries.map((entry) => {
              const checked = picked.has(entry.ref);
              return (
                <div
                  key={entry.ref}
                  className={"lib-picker-row" + (checked ? " checked" : "")}
                  onClick={(event) => {
                    if ((event.target as Element).closest("input")) return;
                    togglePick(entry);
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={"选择 " + entry.name}
                    checked={checked}
                    disabled={!checked && picked.size >= 20}
                    onChange={() => togglePick(entry)}
                  />
                  <span className="lib-picker-name" title={entry.name}>{entry.name}</span>
                  <span className="lib-picker-source" title={pickerSource(entry)}>{pickerSource(entry)}</span>
                </div>
              );
            })
          )}
        </div>
        <footer className="lib-picker-foot">
          <span>已选 {pickedFiles.length} 个文件{pickedFiles.length >= 20 ? "（上限 20）" : ""}</span>
          <div>
            <button type="button" className="lib-btn" onClick={props.onClose}>取消</button>
            <button
              type="button"
              className="lib-btn lib-btn-dark"
              disabled={!pickedFiles.length}
              onClick={() => props.onPick?.(pickedFiles.map((entry) => ({ id: entry.ref, name: entry.name, size: entry.size })))}
            >
              确定
            </button>
          </div>
        </footer>
      </section>
    );
  }

  return (
    <section className={"library-page" + (picker ? " picker" : "")}>
      <header className="lib-page-head">
        <div>
          <h1>资料库</h1>
          <p className="lib-page-desc">管理个人资料和团队共享文件，查看仅保存在本机的工作产物。</p>
        </div>
        <div className="lib-head-actions">
          <label className="lib-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="text"
              value={query}
              maxLength={100}
              placeholder={searchPlaceholder}
              onChange={(event) => {
                const next = event.target.value;
                setQuery(next);
                if (next.trim()) {
                  setSelected(null);
                  setPreview(null);
                  setPreviewError("");
                }
              }}
              aria-label={searchPlaceholder}
            />
            {query && (
              <button type="button" aria-label="清除搜索" onClick={() => setQuery("")}>×</button>
            )}
          </label>
          {source === "personal" && (
            <>
              <button type="button" className="lib-btn" onClick={() => void importFiles()}>
                <span aria-hidden="true">↑</span> 上传
              </button>
              <button type="button" className="lib-btn lib-btn-dark" onClick={() => startDialog("folder")}>
                <span aria-hidden="true">＋</span> 新建
              </button>
            </>
          )}
          {source === "team" && teamView && (
            <>
              {canTeamWrite && (
                <>
                  <button type="button" className="lib-btn" onClick={() => void pickTeamUploads()}>
                    <span aria-hidden="true">↑</span> 上传
                  </button>
                  <button type="button" className="lib-btn lib-btn-dark" onClick={startTeamFolder}>
                    <span aria-hidden="true">＋</span> 新建
                  </button>
                </>
              )}
              <button type="button" className="lib-btn" onClick={() => void openTeamMembers()}>
                成员
              </button>
            </>
          )}
        </div>
      </header>

      <div className="lib-workspace">
        <aside className="lib-tree" aria-label="资料来源"
          style={{ width: treeWidth, flex: `0 0 ${treeWidth}px` }}>
          <button
            type="button"
            className={"lib-tree-shortcut" + (source === "recent" ? " active" : "")}
            onClick={() => selectSource("recent")}
          >
            <span className="lib-tree-icon" aria-hidden="true">◷</span>最近文件
          </button>
          <button
            type="button"
            className={"lib-tree-shortcut" + (source === "favorites" ? " active" : "")}
            onClick={() => selectSource("favorites")}
          >
            <span className="lib-tree-icon" aria-hidden="true">★</span>收藏
          </button>
          <div className="lib-tree-gap" />
          <div className="lib-tree-row">
            {picker ? (
              <span className="lib-tree-tw" aria-hidden="true" />
            ) : (
              <button
                type="button"
                className="lib-tree-tw"
                aria-label={artifactsOpen ? "收起产物目录" : "展开产物目录"}
                onClick={() => toggleCollapsed("root:artifacts")}
              >
                <TreeChevron open={artifactsOpen} />
              </button>
            )}
            <button
              type="button"
              className={"lib-tree-root" + (source === "artifacts" ? " active" : "")}
              onClick={() => selectRoot("artifacts")}
            >
              <span className="lib-tree-icon"><MonitorGlyph /></span>本地产物
            </button>
          </div>
          {!picker &&
            artifactsOpen &&
            artifactDirs.map((entry) => (
              <div key={entry.ref} className="lib-tree-row" style={{ paddingLeft: 22 }}>
                <span className="lib-tree-tw" aria-hidden="true" />
                <button
                  type="button"
                  className={"lib-tree-item" + (source === "artifacts" && parent === entry.ref ? " active" : "")}
                  onClick={() => openArtifactFolder(entry)}
                >
                  <span className="lib-ftype folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                  <span title={entry.name}>{entry.name}</span>
                </button>
              </div>
            ))}
          <div className="lib-tree-row">
            <button
              type="button"
              className="lib-tree-tw"
              aria-label={personalOpen ? "收起资料目录" : "展开资料目录"}
              onClick={() => toggleCollapsed("root:personal")}
            >
              <TreeChevron open={personalOpen} />
            </button>
            <button
              type="button"
              className={"lib-tree-root" + (source === "personal" && !parent ? " active" : "")}
              onClick={() => selectRoot("personal")}
            >
              <span className="lib-tree-icon"><PersonGlyph /></span>个人资料
            </button>
          </div>
          {personalOpen && renderFolderTree(null, 0)}
          {!picker && (
            <>
          <div className="lib-tree-gap" />
          <div className="lib-team-head">
            <span>团队资料</span>
            {props.signedIn && (
              <button
                type="button"
                className="lib-team-add"
                aria-label="创建团队"
                title="创建团队"
                onClick={() => {
                  setDialogError("");
                  setDialog({ kind: "createTeam" });
                  setDialogName("");
                }}
              >
                ＋
              </button>
            )}
          </div>
          {!props.signedIn ? (
            <div className="lib-team-note">
              登录后查看团队资料
              {props.onLogin && (
                <button type="button" onClick={props.onLogin}>登录</button>
              )}
            </div>
          ) : teamsLoading ? (
            <div className="lib-team-note">正在加载团队…</div>
          ) : teamsError ? (
            /无法访问 Steplume 连接器服务/.test(teamsError) ? null : (
              <div className="lib-team-note error">
                {teamsError}
                <button type="button" onClick={() => setTeamVersion((value) => value + 1)}>重试</button>
              </div>
            )
          ) : teams.length === 0 ? (
            <div className="lib-team-note">还没有加入团队</div>
          ) : (
            teams.map((team) => {
              const teamOpen = source === "team" && teamId === team.id && !collapsed.has("team-root:" + team.id);
              return (
                <div key={team.id}>
                  <div className="lib-tree-row">
                    <button
                      type="button"
                      className="lib-tree-tw"
                      aria-label={teamOpen ? "收起团队目录" : "展开团队目录"}
                      onClick={() => toggleTeam(team)}
                    >
                      <TreeChevron open={teamOpen} />
                    </button>
                    <button
                      type="button"
                      className={
                        "lib-tree-item lib-team-item" +
                        (source === "team" && teamId === team.id && !teamFolderId ? " active" : "")
                      }
                      onClick={() => selectTeamExpanded(team)}
                    >
                      <span className="lib-tree-icon"><TeamGlyph /></span>
                      <span>{team.name}</span>
                      <small>{team.role === "admin" ? "管理员" : team.role === "editor" ? "编辑者" : "查看者"}</small>
                    </button>
                  </div>
                  {teamOpen && renderTeamFolderTree("", 0)}
                </div>
              );
            })
          )}
            </>
          )}
        </aside>
        <div
          className="lib-tree-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整资料来源宽度"
          title="拖动调整宽度，双击恢复默认"
          tabIndex={0}
          onPointerDown={beginTreeResize}
          onDoubleClick={() => setTreeWidth(266)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            setTreeWidth(value => Math.min(560, Math.max(200, value + (event.key === "ArrowRight" ? 16 : -16))));
          }}
        />

        <main className={"lib-content" + (!searching && selected ? " previewing" : "")}>
          <div className="lib-crumbbar">
            <div className="lib-crumb">
              {crumbs.map((crumb, index) => (
                <span key={crumb.id + index}>
                  {index > 0 && <i>›</i>}
                  <button
                    type="button"
                    disabled={index === crumbs.length - 1}
                    onClick={() => goCrumb(crumb.id)}
                  >
                    {crumb.name}
                  </button>
                </span>
              ))}
            </div>
            <div className="lib-crumb-actions">
              {selected && selected.source === "team" && (
                <button type="button" className="lib-btn lib-btn-sm" onClick={() => void downloadTeam(selected)}>
                  下载
                </button>
              )}
              {selected && selected.source !== "team" && (
                <>
                  {!picker && selected.source === "artifact" && (
                    <>
                      {props.onOpenTask && <button type="button" className="lib-btn lib-btn-sm" onClick={() => void openArtifactTask(selected)}>查看来源任务</button>}
                      <button type="button" className="lib-btn lib-btn-sm" onClick={() => void revealEntry(selected)}>在文件资源管理器中显示</button>
                    </>
                  )}
                  <button type="button" className="lib-btn lib-btn-sm" onClick={() => void openDefault(selected)}>
                    默认应用打开
                  </button>
                  <button type="button" className="lib-btn lib-btn-sm" disabled={selected.kind === "folder"} onClick={() => void toggleFavorite(selected)}>
                    {selected.favorite ? "取消收藏" : "收藏"}
                  </button>
                </>
              )}
            </div>
          </div>

          {source === "team" && uploads.length > 0 && (
            <div className="lib-upload-panel">
              <div className="lib-upload-head">
                <span>上传到 {selectedTeam?.name || "当前团队"}</span>
                <span>
                  {Math.round(
                    uploads.reduce((sum, item) => sum + (item.size ? Math.min(item.loaded, item.size) / item.size : 0), 0) /
                      Math.max(1, uploads.length) *
                      100,
                  )}%
                </span>
              </div>
              {uploads.map((task) => (
                <div className="lib-upload-row" key={task.uploadId}>
                  <div className="lib-upload-meta">
                    <span>{task.name}</span>
                    <span>
                      {task.status === "failed"
                        ? task.error
                        : task.status === "done"
                          ? "已完成"
                          : Math.round(task.size ? (Math.min(task.loaded, task.size) / task.size) * 100 : 0) + "%"}
                    </span>
                  </div>
                  <div className="lib-progress">
                    <div style={{ width: (task.size ? Math.min(100, (task.loaded / task.size) * 100) : task.status === "done" ? 100 : 0) + "%" }} />
                  </div>
                  {task.status === "failed" && (
                    <button type="button" className="lib-btn lib-btn-sm" onClick={() => void runTeamUpload(task)}>
                      重试
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {error && !searching && !selected && (
            <div className="lib-list">
              {listHead}
              <div className="lib-inline-error">
                <div className="lib-ie-mark" aria-hidden="true">!</div>
                <div className="lib-ie-body">
                  <h3>文件列表加载失败</h3>
                  <p>{error}</p>
                  <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={refresh}>重试</button>
                </div>
              </div>
            </div>
          )}

          {!error && loading && !selected && !searching && (
            <div className="lib-list">
              {listHead}
              <div className="lib-status-line">正在读取文件…</div>
              {Array.from({ length: 6 }).map((_, index) => (
                <div className="lib-skeleton-row" key={index} />
              ))}
            </div>
          )}

          {!loading && searching && (
            <div className="lib-search-region">
              <div className="lib-region-head">搜索「{query.trim()}」</div>
              {error ? (
                <div className="lib-inline-error">
                  <div className="lib-ie-mark" aria-hidden="true">!</div>
                  <div className="lib-ie-body">
                    <h3>搜索暂时不可用</h3>
                    <p>{error}</p>
                    <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={refresh}>重试</button>
                  </div>
                </div>
              ) : visibleEntries.length === 0 ? (
                <div className="lib-list-empty">
                  <div className="lib-empty-box">
                    <h3>{empty[0]}</h3>
                    <p>{empty[1]}</p>
                    <button type="button" className="lib-btn" onClick={() => setQuery("")}>清除搜索</button>
                  </div>
                </div>
              ) : (
                <div className="lib-search-results">
                  {visibleEntries.map((entry) => (
                    <button type="button" className="lib-result-item" key={entry.ref} onClick={() => openEntry(entry)}>
                      <span className={"lib-ftype " + fileKind(entry)} aria-hidden="true"><FileGlyph kind={fileKind(entry)} /></span>
                      <span>{highlight(entry.name, query)}</span>
                      <span className="lib-result-path" title={browseArtifacts ? entry.detail : undefined}>
                        {browseArtifacts ? entry.detail : entrySourceLabel(entry)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {!error && !loading && !searching && !selected && (
            <div className="lib-list">
              {listHead}
              {visibleEntries.length > 0 ? (
                visibleEntries.map((entry) => (
                  <div className={"lib-file-row" + (source === "recent" || source === "favorites" ? " refs" : "") + (source === "team" ? " team" : "") + (picker ? " picking" : "")} key={entry.ref}>
                    {picker && (
                      <input
                        type="checkbox"
                        aria-label={"选择 " + entry.name}
                        disabled={entry.kind === "folder" || (!picked.has(entry.ref) && picked.size >= 20)}
                        checked={picked.has(entry.ref)}
                        onChange={() => togglePick(entry)}
                      />
                    )}
                    <button type="button" className="lib-file-cell" onClick={() => openEntry(entry)}>
                      <span className={"lib-ftype " + fileKind(entry)} aria-hidden="true"><FileGlyph kind={fileKind(entry)} /></span>
                      <span className="lib-file-name">
                        <b>{entry.name}</b>
                      </span>
                    </button>
                    <span className="lib-cell-muted">
                      {source === "team"
                        ? (entry.kind === "folder"
                          ? (entry.canEdit ? "可编辑" : "只读")
                          : (entry.createdByName || "—"))
                        : source === "recent" || source === "favorites" ? entrySourceLabel(entry) : dateText(entry.updated)}
                    </span>
                    <span className="lib-cell-muted">
                      {source === "team"
                        ? dateText(entry.updated)
                        : source === "recent" || source === "favorites" ? dateText(entry.opened)
                          : browseArtifacts
                            ? (entry.kind === "folder" ? sizeText(entry.size) : (entry.artifactState ? artifactStates[entry.artifactState] : "—"))
                            : sizeText(entry.size)}
                    </span>
                    {entry.source === "artifact" && entry.kind === "folder" ? <span /> : (
                      <button type="button" className="lib-more" title="更多" aria-label={"更多操作 " + entry.name} onClick={(event) => openMenu(event, entry)}>
                        ⋯
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <div className="lib-list-empty">
                  <div className="lib-empty-box">
                    <h3>{empty[0]}</h3>
                    <p>{empty[1]}</p>
                    {source === "personal" && (
                      <div className="lib-state-actions">
                        <button type="button" className="lib-btn" onClick={() => void importFiles()}>↑ 上传</button>
                        <button type="button" className="lib-btn lib-btn-dark" onClick={() => startDialog("folder")}>＋ 新建</button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {!searching && selected && (
            <div className="lib-doc">
              {readonly && (
                <div className="lib-readonly-bar">
                  <span aria-hidden="true">★</span>
                  <span>{selected.source === "team" ? "团队资料 · 只读预览" : "只读 · 可浏览与收藏"}</span>
                  <button type="button" className="lib-btn lib-btn-sm" onClick={() => void toggleFavorite(selected)}>
                    {selected.favorite ? "取消收藏" : "收藏"}
                  </button>
                </div>
              )}
              {previewBusy && (
                <>
                  <div className="lib-status-line">正在读取预览…</div>
                  <div className="lib-skeleton-row" />
                  <div className="lib-skeleton-row" />
                  <div className="lib-skeleton-row" />
                </>
              )}
              {!previewBusy && previewError && (
                <div className="lib-inline-error">
                  <div className="lib-ie-mark" aria-hidden="true">!</div>
                  <div className="lib-ie-body">
                    <h3>文件内容加载失败</h3>
                    <p>{previewError}</p>
                    <div className="lib-state-actions">
                      <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => void loadPreview(selected)}>重试</button>
                      <button type="button" className="lib-btn lib-btn-sm" onClick={() => void openDefault(selected)}>默认应用打开</button>
                    </div>
                  </div>
                </div>
              )}
              {!previewBusy && !previewError && preview && preview.size === 0 && (
                <div className="lib-empty-preview">
                  <div className="lib-empty-box">
                    <h3>这个文件是空文件</h3>
                    <p>文件大小为 0 字节，没有可预览的内容。</p>
                  </div>
                </div>
              )}
              {!previewBusy && !previewError && preview && preview.size > 0 && viewerBuffer && (
                <div className="lib-viewer">
                  <FileViewer
                    buffer={viewerBuffer}
                    filename={preview.name}
                    options={{ theme: "light", locale: "zh-CN", toolbar: { position: "bottom-right" } }}
                    style={{ width: "100%", height: "100%" }}
                  />
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {menu && (
        <div className="lib-menu" style={{ left: menu.x, top: menu.y }}>
          {menu.entry.source === "team" ? (
            <>
              {menu.entry.kind !== "folder" && (
                <>
                  <button type="button" onClick={() => { void downloadTeam(menu.entry); setMenu(null); }}>下载</button>
                  <button type="button" onClick={() => { void openDefault(menu.entry); setMenu(null); }}>默认应用打开</button>
                  <button type="button" onClick={() => { void toggleFavorite(menu.entry); setMenu(null); }}>
                    {menu.entry.favorite ? "取消收藏" : "收藏"}
                  </button>
                </>
              )}
              {menu.entry.canEdit && (
                <>
                  <button type="button" onClick={() => startDialog("teamRename", menu.entry)}>重命名</button>
                  <button type="button" onClick={() => startDialog("teamMove", menu.entry)}>移动到</button>
                  <button type="button" className="danger" onClick={() => startDialog("teamRemove", menu.entry)}>移除</button>
                </>
              )}
            </>
          ) : (
            <>
              {menu.entry.kind !== "folder" && (
                <>
                  <button type="button" onClick={() => { void openDefault(menu.entry); setMenu(null); }}>默认应用打开</button>
                  {!picker && (
                    <button type="button" onClick={() => void revealEntry(menu.entry)}>在文件资源管理器中显示</button>
                  )}
                  {!picker && menu.entry.source === "artifact" && props.onOpenTask && (
                    <button type="button" onClick={() => void openArtifactTask(menu.entry)}>查看来源任务</button>
                  )}
                  <button type="button" onClick={() => { void toggleFavorite(menu.entry); setMenu(null); }}>
                    {menu.entry.favorite ? "取消收藏" : "收藏"}
                  </button>
                </>
              )}
              {menu.entry.source === "personal" && (
                <>
                  <button type="button" onClick={() => startDialog("rename", menu.entry)}>重命名</button>
                  <button type="button" onClick={() => startDialog("move", menu.entry)}>移动到</button>
                  <button type="button" className="danger" onClick={() => startDialog("delete", menu.entry)}>删除</button>
                </>
              )}
              {menu.entry.kind !== "folder" && (
                <>
                  <div className="lib-menu-divider" />
                  <button type="button" onClick={() => startShare(menu.entry)}>共享到团队资料</button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {dialog && (
        <div
          className="lib-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !dialogBusy) setDialog(null);
          }}
        >
          <section className="lib-dialog" role="dialog" aria-modal="true">
            <h3>
              {dialog.kind === "folder" || dialog.kind === "teamFolder" ? "新建文件夹"
                : dialog.kind === "rename" || dialog.kind === "teamRename" ? "重命名"
                  : dialog.kind === "move" || dialog.kind === "teamMove" ? "移动到文件夹"
                    : dialog.kind === "delete" ? "删除资料"
                      : dialog.kind === "teamRemove" ? "移除团队资料"
                        : dialog.kind === "createTeam" ? "创建团队空间"
                          : "共享到团队资料"}
            </h3>
            {dialog.kind === "delete" || dialog.kind === "teamRemove" ? (
              <>
                <p>
                  {dialog.kind === "teamRemove"
                    ? "移除后，团队成员将无法再看到这份资料。"
                    : "删除后，本资料将从本机永久删除，无法恢复。"}
                </p>
                {dialog.entry?.kind === "folder" && dialog.kind === "delete" && (
                  <p>包含下级文件与文件夹，将一并删除。</p>
                )}
              </>
            ) : dialog.kind === "share" ? (
              <>
                <div className="lib-field">
                  目标团队
                  <div className={"lib-move-select" + (sharePicker === "team" ? " open" : "")}>
                    <button
                      type="button"
                      className={"lib-move-trigger" + (shareTeamName ? "" : " placeholder")}
                      aria-haspopup="listbox"
                      aria-expanded={sharePicker === "team"}
                      disabled={dialogBusy}
                      onClick={() => setSharePicker((value) => value === "team" ? null : "team")}
                    >
                      <span>{shareTeamName || "选择团队"}</span>
                      <TreeChevron open={sharePicker === "team"} />
                    </button>
                    {sharePicker === "team" && (
                      <div className="lib-move-panel" role="listbox">
                        {shareTeams.map((team) => (
                          <button
                            key={team.id}
                            type="button"
                            role="option"
                            aria-selected={team.id === shareTeamId}
                            className={"lib-move-option" + (team.id === shareTeamId ? " active" : "")}
                            onClick={() => {
                              setShareTeamId(team.id);
                              setShareFolderId("");
                              setShareUploadId(crypto.randomUUID());
                              void loadShareFolders(team.id);
                              setSharePicker(null);
                            }}
                          >
                            <span className="lib-move-team" aria-hidden="true"><TeamGlyph /></span>
                            <span className="lib-move-label">{team.name}</span>
                            {team.id === shareTeamId && <span className="lib-move-check" aria-hidden="true">✓</span>}
                          </button>
                        ))}
                        {shareTeams.length === 0 && <div className="lib-move-empty">没有可写入的团队</div>}
                      </div>
                    )}
                  </div>
                </div>
                <div className="lib-field">
                  目标文件夹
                  <div className={"lib-move-select" + (sharePicker === "folder" ? " open" : "")}>
                    <button
                      type="button"
                      className="lib-move-trigger"
                      aria-haspopup="listbox"
                      aria-expanded={sharePicker === "folder"}
                      disabled={dialogBusy}
                      onClick={() => setSharePicker((value) => value === "folder" ? null : "folder")}
                    >
                      <span>{shareFolderName}</span>
                      <TreeChevron open={sharePicker === "folder"} />
                    </button>
                    {sharePicker === "folder" && (
                      <div className="lib-move-panel" role="listbox">
                        <button
                          type="button"
                          role="option"
                          aria-selected={shareFolderId === ""}
                          className={"lib-move-option" + (shareFolderId === "" ? " active" : "")}
                          onClick={() => {
                            setShareFolderId("");
                            setShareUploadId(crypto.randomUUID());
                            setSharePicker(null);
                          }}
                        >
                          <span className="lib-move-folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                          <span className="lib-move-label">团队根目录</span>
                          {shareFolderId === "" && <span className="lib-move-check" aria-hidden="true">✓</span>}
                        </button>
                        {shareFolders.map((folder) => (
                          <button
                            key={folder.id}
                            type="button"
                            role="option"
                            aria-selected={folder.id === shareFolderId}
                            className={"lib-move-option" + (folder.id === shareFolderId ? " active" : "")}
                            style={{ paddingLeft: 10 + teamFolderDepth(shareFolders, folder.id) * 14 }}
                            onClick={() => {
                              setShareFolderId(folder.id);
                              setShareUploadId(crypto.randomUUID());
                              setSharePicker(null);
                            }}
                          >
                            <span className="lib-move-folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                            <span className="lib-move-label">{folder.name}</span>
                            {folder.id === shareFolderId && <span className="lib-move-check" aria-hidden="true">✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : dialog.kind === "move" || dialog.kind === "teamMove" ? (
              <div className="lib-field">
                目标位置
                <div className={"lib-move-select" + (movePickerOpen ? " open" : "")}>
                  <button
                    type="button"
                    className={"lib-move-trigger" + (moveSelectedName ? "" : " placeholder")}
                    aria-haspopup="listbox"
                    aria-expanded={movePickerOpen}
                    onClick={() => setMovePickerOpen((value) => !value)}
                  >
                    <span>{moveSelectedName || "选择目标文件夹"}</span>
                    <TreeChevron open={movePickerOpen} />
                  </button>
                  {movePickerOpen && (
                    <div className="lib-move-panel" role="listbox">
                      {moveRootAllowed && (
                        <button
                          type="button"
                          role="option"
                          aria-selected={dialogMove === ""}
                          className={"lib-move-option" + (dialogMove === "" ? " active" : "")}
                          onClick={() => {
                            setDialogMove("");
                            setMovePickerOpen(false);
                          }}
                        >
                          <span className="lib-move-folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                          <span className="lib-move-label">{moveRootLabel}</span>
                          {dialogMove === "" && <span className="lib-move-check" aria-hidden="true">✓</span>}
                        </button>
                      )}
                      {moveFolders.map((folder) => (
                        <button
                          key={folder.id}
                          type="button"
                          role="option"
                          aria-selected={dialogMove === folder.id}
                          className={"lib-move-option" + (dialogMove === folder.id ? " active" : "")}
                          style={{ paddingLeft: 10 + folder.depth * 14 }}
                          onClick={() => {
                            setDialogMove(folder.id);
                            setMovePickerOpen(false);
                          }}
                        >
                          <span className="lib-move-folder" aria-hidden="true"><FileGlyph kind="folder" /></span>
                          <span className="lib-move-label">{folder.name}</span>
                          {dialogMove === folder.id && <span className="lib-move-check" aria-hidden="true">✓</span>}
                        </button>
                      ))}
                      {!moveRootAllowed && moveFolders.length === 0 && (
                        <div className="lib-move-empty">没有可移动到的位置</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <label className="lib-field">
                {dialog.kind === "folder" || dialog.kind === "teamFolder" ? "文件夹名称"
                  : dialog.kind === "createTeam" ? "团队名称" : "文件名称"}
                <input
                  autoFocus
                  value={dialogName}
                  maxLength={100}
                  placeholder="输入名称"
                  onChange={(event) => setDialogName(event.target.value)}
                />
              </label>
            )}
            <div className="lib-form-err">{dialogError}</div>
            <div className="lib-dialog-actions">
              <button type="button" className="lib-btn" disabled={dialogBusy} onClick={() => setDialog(null)}>取消</button>
              <button
                type="button"
                className={
                  "lib-btn " +
                  (dialog.kind === "delete" || dialog.kind === "teamRemove" ? "lib-btn-danger" : "lib-btn-dark")
                }
                disabled={
                  dialogBusy ||
                  (dialog.kind !== "delete" &&
                    dialog.kind !== "teamRemove" &&
                    dialog.kind !== "move" &&
                    dialog.kind !== "teamMove" &&
                    dialog.kind !== "share" &&
                    !dialogName.trim()) ||
                  (dialog.kind === "share" && !shareTeamId) ||
                  moveIncomplete
                }
                onClick={() => void submitDialog()}
              >
                {dialogBusy
                  ? "处理中…"
                  : dialog.kind === "delete"
                    ? "确认删除"
                    : dialog.kind === "teamRemove"
                      ? "确认移除"
                      : dialog.kind === "move" || dialog.kind === "teamMove"
                        ? "移动到此处"
                        : dialog.kind === "rename" || dialog.kind === "teamRename"
                          ? "保存"
                          : dialog.kind === "share"
                            ? "共享"
                            : "创建"}
              </button>
            </div>
          </section>
        </div>
      )}

      {teamMembersOpen && teamView && selectedTeam && (
        <div
          className="lib-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !memberBusy) setTeamMembersOpen(false);
          }}
        >
          <section className="lib-dialog lib-members-dialog" role="dialog" aria-label="团队成员">
            <h3>团队成员 · {selectedTeam.name}</h3>
            <p>管理员管理团队及全部文件，编辑者上传和整理自己创建的内容，查看者可浏览、预览和下载。</p>
            {memberError && <div className="lib-form-err">{memberError}</div>}
            <div className="lib-member-list">
              {teamMembers.map((member) => (
                <div className="lib-member-row" key={member.id}>
                  <span>{member.username}</span>
                  <select
                    value={member.role}
                    disabled={!canTeamAdmin || memberBusy || member.id === selectedTeam.ownerId}
                    onChange={(event) => void changeTeamMember(member, event.target.value as LibraryTeamRole)}
                  >
                    <option value="admin">管理员</option>
                    <option value="editor">编辑者</option>
                    <option value="viewer">查看者</option>
                  </select>
                  {canTeamAdmin && member.id !== selectedTeam.ownerId && (
                    <button type="button" className="lib-btn lib-btn-sm" disabled={memberBusy} onClick={() => void removeTeamMember(member)}>
                      移除
                    </button>
                  )}
                </div>
              ))}
              {teamMembers.length === 0 && !memberBusy && <div className="lib-team-note">还没有成员</div>}
            </div>
            {canTeamAdmin && (
              <form
                className="lib-member-add"
                onSubmit={(event) => {
                  event.preventDefault();
                  void addTeamMember();
                }}
              >
                <input
                  value={memberName}
                  maxLength={64}
                  placeholder="同组织 Steplume 账号"
                  onChange={(event) => setMemberName(event.target.value)}
                />
                <select value={memberRole} onChange={(event) => setMemberRole(event.target.value as LibraryTeamRole)}>
                  <option value="viewer">查看者</option>
                  <option value="editor">编辑者</option>
                  <option value="admin">管理员</option>
                </select>
                <button type="submit" className="lib-btn lib-btn-dark lib-btn-sm" disabled={memberBusy || !memberName.trim()}>
                  添加成员
                </button>
              </form>
            )}
            <div className="lib-dialog-actions">
              <button type="button" className="lib-btn" onClick={() => setTeamMembersOpen(false)}>关闭</button>
            </div>
          </section>
        </div>
      )}

    </section>
  );
}
