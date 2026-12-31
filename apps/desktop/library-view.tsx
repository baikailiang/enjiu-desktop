import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FileViewerHandle } from "@file-viewer/react-full";
import FileViewer from "./file-viewer";
import { SecuritySelect } from "./security-select";
import type { MaterialPick } from "../../packages/contracts";
import { artifactLibraryRoot } from "../../packages/contracts/library";
import type {
  LibraryBreadcrumb,
  LibraryEntry,
  LibraryFileBytes,
  LibraryFolder,
  LibraryList,
  LibraryOrgLibrary,
  LibraryTeam,
  LibraryTeamFolder,
  LibraryTeamMember,
  LibraryTeamRole,
  LibraryTeamUploadPick,
  LibraryTeamView,
} from "../../packages/contracts/library";
import { friendlyError, useFeedback } from "./feedback";
import { MaskIcon } from "./mask-icon";
import "./library.css";

const api = window.desk.library;
const personalPrefix = "library:personal:";
const artifactStates = { pending: "待保存", saved: "已保存", failed: "保存失败" };

type Source = "personal" | "artifacts" | "recent" | "favorites" | "team" | "org";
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
  | "share"
  | "batchDelete";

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
  entryId?: string;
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
      : entry.source === "org"
        ? (entry.orgName ? entry.orgName + "资料库" : "学校组织资料")
        : "本地产物";
}

function fileDisplayTitle(name: string) {
  return name.replace(/\.(pdf|docx?|xlsx?|csv|pptx?|dps|md|markdown|txt|rtf|png|jpe?g|webp|gif|bmp|svg|html?|mhtml|mp3|mpeg|wav|ogg|oga|opus|m4a|aac|flac|weba|mp4|webm|mov|m3u8)$/i, "") || name;
}

function fileExtension(name: string) {
  return /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase() ?? "";
}

function previewTextKind(name: string): "markdown" | "plain" | "" {
  const ext = fileExtension(name);
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "txt") return "plain";
  return "";
}

type PreviewMediaKind = "audio" | "video";
const PREVIEW_MEDIA_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  mpeg: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg; codecs=opus",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

function previewMediaKind(name: string): PreviewMediaKind | "" {
  const ext = fileExtension(name);
  if (["mp3", "mpeg", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba"].includes(ext)) return "audio";
  if (["mp4", "webm", "mov"].includes(ext)) return "video";
  return "";
}

/** md 与 excel 预览按文档流左对齐、铺满可用宽度；其它类型保持居中阅读栏。 */
function previewAlignLeft(name: string) {
  const ext = fileExtension(name);
  return ext === "md" || ext === "markdown" || ext === "xlsx" || ext === "xls" || ext === "csv";
}

function stripMatchingHeading(markdown: string, title: string) {
  const text = markdown.replace(/^\uFEFF/, "");
  const match = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/.exec(text);
  if (match && match[1].trim().toLowerCase() === title.trim().toLowerCase()) return text.slice(match[0].length);
  return text;
}

const LIBRARY_VIEWER_CSS = `
.file-viewer-web-shell,
.file-viewer-web-content,
.file-render { background: #fff !important; color: #333 !important; }
.file-render .pdf-shell,
.file-render .pdf-wrapper,
.file-render .docx-fit-viewer,
.file-render .docx-wrapper,
.file-render .pptx-viewer-shell,
.file-render .excel-wrapper,
.file-render .image-viewer,
.file-render .image-stage,
.file-render .odf-viewer,
.file-render .flyfish-rtf-viewer { background: #fff !important; }
.file-render .docx-page-frame > section.docx,
.file-render .docx-flow-frame > section.docx,
.file-render .flyfish-pptx-content .slide,
.file-render .image-stage img,
.file-render .odf-page,
.file-render .flyfish-rtf-paper { box-shadow: none !important; }
.file-render .image-stage { padding: 0 !important; }
.file-render .image-toolbar { display: none !important; }
`;

function installLibraryViewerStyles(root: ShadowRoot) {
  const existing = root.querySelector<HTMLStyleElement>("style[data-library-preview-viewer]");
  if (existing) return () => existing.remove();
  const style = root.ownerDocument.createElement("style");
  style.dataset.libraryPreviewViewer = "true";
  style.textContent = LIBRARY_VIEWER_CSS;
  root.appendChild(style);
  return () => style.remove();
}

function teamRoleText(role: LibraryTeamRole) {
  return role === "admin" ? "管理员" : role === "editor" ? "编辑者" : "查看者";
}
function teamCardMeta(team: LibraryTeam) {
  if (typeof team.materialCount === "number") {
    const parts = [team.materialCount + " 份资料"];
    const updated = Date.parse(team.updatedAt || "");
    if (Number.isFinite(updated) && updated > 0) parts.push("更新于 " + dateText(updated));
    return parts.join(" · ");
  }
  return teamRoleText(team.role) + " · " + team.memberCount + " 位成员";
}
function orgCardMeta(org: LibraryOrgLibrary) {
  const parts = [org.materialCount + " 份资料"];
  const updated = Date.parse(org.updatedAt || "");
  if (Number.isFinite(updated) && updated > 0) parts.push("更新于 " + dateText(updated));
  return parts.join(" · ");
}
function teamCardTitle(team: LibraryTeam) {
  const parts = [team.name, teamCardMeta(team)];
  const created = Date.parse(team.createdAt);
  if (Number.isFinite(created)) {
    const date = new Date(created);
    parts.push(date.getFullYear() + "年" + (date.getMonth() + 1) + "月" + date.getDate() + "日创建");
  }
  return parts.join(" · ");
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
type LibTypeFilter = "" | "slides" | "image" | "doc" | "sheet" | "video";
const libTypeFilters: Array<{ value: Exclude<LibTypeFilter, "">; label: string }> = [
  { value: "slides", label: "幻灯片" },
  { value: "image", label: "图片" },
  { value: "doc", label: "文档" },
  { value: "sheet", label: "表格" },
  { value: "video", label: "视频" },
];
const VIDEO_EXT = "mp4|webm|mov|m4v|avi|mkv|flv|wmv|m3u8";
const VIDEO_FILE_PATTERN = new RegExp("\\.(" + VIDEO_EXT + ")\\b");
const VIDEO_WORD_PATTERN = new RegExp("\\b(" + VIDEO_EXT + ")\\b");
function matchesLibType(entry: LibraryEntry, filter: LibTypeFilter) {
  if (!filter) return true;
  if (entry.kind === "folder") return false;
  const hint = (entry.name + " " + entry.detail).toLowerCase();
  if (filter === "slides") return fileKind(entry) === "slides" || /\.(pptx?|dps)\b/.test(hint) || /\b(pptx?|dps)\b/.test(hint);
  if (filter === "image") return /\.(png|jpe?g|webp|gif|bmp|svg)\b/.test(hint) || /\b(png|jpe?g|webp|gif|bmp|svg)\b/.test(hint);
  if (filter === "sheet") return fileKind(entry) === "sheet" || /\.(xlsx?|csv)\b/.test(hint) || /\b(xlsx?|csv)\b/.test(hint);
  if (filter === "video") return previewMediaKind(entry.name) === "video" || VIDEO_FILE_PATTERN.test(hint) || VIDEO_WORD_PATTERN.test(hint);
  return fileKind(entry) === "doc" || /\.(docx?|md|txt|pdf|rtf)\b/.test(hint) || /\b(docx?|md|txt|pdf|rtf)\b/.test(hint);
}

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

type LibraryIconKind = "folder" | "pdf" | "word" | "md" | "excel" | "ppt" | "image" | "web" | "audio" | "video";
function libraryIconKindFromText(kind: string, name: string, detail: string): LibraryIconKind {
  if (kind === "folder") return "folder";
  const hint = (name + " " + detail).toLowerCase();
  if (/\.pdf\b/.test(hint) || /\bpdf\b/.test(hint)) return "pdf";
  if (/\.(xlsx?|csv)\b/.test(hint) || /\b(xlsx?|csv)\b/.test(hint)) return "excel";
  if (/\.(pptx?|dps)\b/.test(hint) || /\b(pptx?|dps)\b/.test(hint)) return "ppt";
  if (/\.(png|jpe?g|webp|gif|bmp|svg)\b/.test(hint) || /\b(png|jpe?g|webp|gif|bmp|svg)\b/.test(hint)) return "image";
  if (/\.(html?|mhtml)\b/.test(hint) || /\b(html?|mhtml)\b/.test(hint)) return "web";
  if (/\.(md|markdown)\b/.test(hint) || /\bmd\s*文件\b/.test(hint) || /\bmarkdown\b/.test(hint)) return "md";
  if (/\.(mp3|mpeg|wav|ogg|oga|opus|m4a|aac|flac|weba|midi|mid)\b/.test(hint) || /\b(mp3|mpeg|wav|m4a|audio)\b/.test(hint)) return "audio";
  if (/\.(mp4|webm|mov|m3u8)\b/.test(hint) || /\b(mp4|webm|mov|video)\b/.test(hint)) return "video";
  return "word";
}
function libraryIconKind(entry: LibraryEntry): LibraryIconKind {
  return libraryIconKindFromText(entry.kind, entry.name, entry.detail);
}
function LibraryTypeIcon({ entry }: { entry: LibraryEntry }) {
  const kind = libraryIconKind(entry);
  return (
    <span className={"lib-ftype lib-ftype-" + kind} aria-hidden="true">
      <img src={"./illustrations/library-" + kind + ".png"} alt="" draggable={false} />
    </span>
  );
}

function FavoriteIcon({ favorite }: { favorite: boolean; }) {
  return <MaskIcon icon={favorite ? "library/favorite-on" : "library/favorite-off"} className="lib-favorite-icon" />;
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

function OrgGlyph() {
  return (
    <svg className="lib-tree-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 20V8l8-4 8 4v12" />
      <path d="M9 20v-5h6v5M8 10h.01M12 10h.01M16 10h.01M8 13h.01M12 13h.01M16 13h.01" />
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
  if (source === "org") return ["该组织资料库暂无资料", "学校管理端上传资料后会显示在这里。"];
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
  const [source, setSource] = useState<Source>("recent");
  const [pickerTab, setPickerTab] = useState<"recent" | "personal" | "team">("recent");
  const browseArtifacts = source === "artifacts" && !picker;
  const [parent, setParent] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<LibTypeFilter>("");
  const [teamDirectory, setTeamDirectory] = useState(true);
  const [teamMenuId, setTeamMenuId] = useState<string>();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batchMode, setBatchMode] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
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
  const [menu, setMenu] = useState<{ entry: LibraryEntry; x: number; y: number; triggerTop: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<FileViewerHandle>(null);
  const viewerWrapRef = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; entry?: LibraryEntry; entries?: LibraryEntry[] } | null>(null);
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
  const [orgLibraries, setOrgLibraries] = useState<LibraryOrgLibrary[]>([]);
  const [orgLibrariesError, setOrgLibrariesError] = useState("");
  const [orgLibraryVersion, setOrgLibraryVersion] = useState(0);
  const [orgLibraryId, setOrgLibraryId] = useState<number | null>(null);
  const [teamsLoading, setTeamsLoading] = useState(false);
  const [teamsError, setTeamsError] = useState("");
  const [teamVersion, setTeamVersion] = useState(0);
  const [teamId, setTeamId] = useState("");
  const [teamFolderId, setTeamFolderId] = useState("");
  const [teamView, setTeamView] = useState<LibraryTeamView | null>(null);
  const [teamMembersOpen, setTeamMembersOpen] = useState(false);
  const [memberTeamId, setMemberTeamId] = useState("");
  const [teamMembers, setTeamMembers] = useState<LibraryTeamMember[]>([]);
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState<LibraryTeamRole>("viewer");
  const [memberError, setMemberError] = useState("");
  const [memberBusy, setMemberBusy] = useState(false);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [uploadCollapsed, setUploadCollapsed] = useState(false);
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
  const typedEntries = useMemo(
    () => (typeFilter ? visibleEntries.filter((entry) => matchesLibType(entry, typeFilter)) : visibleEntries),
    [visibleEntries, typeFilter],
  );
  const selectableEntries = useMemo(() => typedEntries.filter((entry) => entry.source !== "org"), [typedEntries]);
  const checkedEntries = useMemo(() => typedEntries.filter((entry) => checked.has(entry.ref)), [typedEntries, checked]);
  const favoriteTargets = useMemo(
    () => checkedEntries.filter((entry) => entry.source !== "org" && entry.kind !== "folder"),
    [checkedEntries],
  );
  const deleteTargets = useMemo(
    () => checkedEntries.filter((entry) => entry.source === "personal" || (entry.source === "team" && entry.canEdit)),
    [checkedEntries],
  );
  const allChecked = selectableEntries.length > 0 && selectableEntries.every((entry) => checked.has(entry.ref));
  const allFavorite = favoriteTargets.length > 0 && favoriteTargets.every((entry) => entry.favorite);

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
          if (typeFilter) {
            const [personal, artifacts] = await Promise.all([
              api.list({ source: "personal", flat: true, query: query.trim() }),
              api.list({ source: "artifacts", query: query.trim() }),
            ]);
            if (alive) {
              setList({
                entries: [...personal.entries, ...artifacts.entries].sort((a, b) => b.updated - a.updated),
                breadcrumbs: [{ id: "", name: "全部文件" }],
              });
            }
            return;
          }
          if (!picker && source === "team" && teamDirectory) {
            if (alive) {
              setTeamView(null);
              setList({ entries: [], breadcrumbs: [] });
            }
            return;
          }
          if (source === "org") {
            if (orgLibraryId == null) {
              if (alive) setList({ entries: [], breadcrumbs: [] });
              return;
            }
            const value = await api.orgMaterials(orgLibraryId, query.trim());
            if (alive) {
              setList({
                entries: value.entries,
                breadcrumbs: [{ id: "", name: value.org.name + "资料库" }],
              });
            }
          } else if (source === "team") {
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
  }, [source, parent, query, version, artifactVersion, teamId, teamFolderId, orgLibraryId, browseArtifacts, props.accountKey, picker, pickerTab, props.signedIn, teamDirectory, typeFilter]);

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
    if (!props.signedIn || picker) {
      setOrgLibraries([]);
      setOrgLibrariesError("");
      setOrgLibraryId(null);
      return;
    }
    let alive = true;
    setOrgLibrariesError("");
    void api
      .orgLibraries()
      .then((items) => {
        if (!alive) return;
        setOrgLibraries(items);
        setOrgLibraryId((current) => {
          if (current != null && items.some((item) => item.id === current)) return current;
          if (source === "org") setSource("personal");
          return items[0]?.id ?? null;
        });
      })
      .catch((cause) => {
        if (!alive) return;
        setOrgLibraries([]);
        setOrgLibrariesError(friendlyError(cause, "学校组织资料加载失败，请重试"));
      });
    return () => {
      alive = false;
    };
  }, [props.signedIn, props.accountKey, orgLibraryVersion, picker]);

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
      setMemberTeamId("");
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
    setMemberTeamId("");
    setUploads([]);
    setOrgLibraries([]);
    setOrgLibrariesError("");
    setOrgLibraryId(null);
    setSelected((current) => (current?.source === "team" || current?.source === "org" ? null : current));
    setPreview(null);
    setPreviewError("");
    setSource((current) => (current === "team" || current === "org" ? "personal" : current));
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
    setChecked(new Set());
    setBatchMode(false);
  }, [source, parent, teamId, teamFolderId, orgLibraryId, query, typeFilter, teamDirectory]);
  useEffect(() => {
    setTeamMenuId(undefined);
  }, [teamDirectory]);
  useEffect(() => {
    if (!teamMenuId) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element)?.closest(".lib-team-card-more")) setTeamMenuId(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTeamMenuId(undefined);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [teamMenuId]);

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
    setTypeFilter("");
    setUploads([]);
    resetView();
    refresh();
  }

  function switchMainTab(next: "recent" | "mine" | "team") {
    if (next === "recent") {
      setTeamDirectory(true);
      if (source !== "recent" || typeFilter) selectSource("recent");
      return;
    }
    if (next === "mine") {
      setTeamDirectory(true);
      if ((source !== "personal" && source !== "artifacts" && source !== "favorites") || typeFilter) selectSource("personal");
      return;
    }
    if (source === "team" || source === "org") {
      setTeamDirectory(true);
      setQuery("");
      setTypeFilter("");
      setSelected(null);
      setPreview(null);
      setPreviewError("");
      setMenu(null);
      setTeamFolderId("");
      setUploads([]);
      return;
    }
    setTeamDirectory(true);
    selectSource("team");
  }

  function toggleTypeFilter(next: Exclude<LibTypeFilter, "">) {
    if (typeFilter === next) {
      setTypeFilter("");
      if (source !== "recent") selectSource("recent");
      return;
    }
    setMenu(null);
    setParent(null);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setUploads([]);
    setTeamDirectory(true);
    setTeamFolderId("");
    setSource("recent");
    setTypeFilter(next);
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

  function selectOrgLibrary(org: LibraryOrgLibrary) {
    setSource("org");
    setTeamDirectory(false);
    setOrgLibraryId(org.id);
    setParent(null);
    setQuery("");
    setTypeFilter("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setUploads([]);
    setMenu(null);
    refresh();
  }

  function selectTeam(team: LibraryTeam) {
    setSource("team");
    setTeamDirectory(false);
    setTeamId(team.id);
    setTeamFolderId("");
    setUploads([]);
    setParent(null);
    setQuery("");
    setTypeFilter("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    refresh();
  }

  function openTeamFolder(folderId: string) {
    setSource("team");
    setTeamDirectory(false);
    setTeamFolderId(folderId);
    setQuery("");
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    refresh();
  }

  function closePreview() {
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setMenu(null);
  }

  function openEntry(entry: LibraryEntry) {
    setMenu(null);
    setChecked(new Set());
    setBatchMode(false);
    if (entry.source === "org") {
      if (!entry.orgId || !entry.orgMaterialId) return;
      if (searching) setQuery("");
      setSelected(entry);
      setPreview(null);
      setPreviewError("");
      void loadOrgPreview(entry.orgId, entry.orgMaterialId, entry.name);
      return;
    }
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

  async function loadOrgPreview(orgId: number, materialId: number, name: string) {
    setPreviewBusy(true);
    setPreviewError("");
    try {
      setPreview(await api.orgBytes(orgId, materialId, name));
    } catch (cause) {
      setPreview(null);
      setPreviewError(friendlyError(cause, "预览失败，请重试或下载后查看"));
    } finally {
      setPreviewBusy(false);
    }
  }

  function retryPreview(entry: LibraryEntry) {
    if (entry.source === "org" && entry.orgId && entry.orgMaterialId) {
      void loadOrgPreview(entry.orgId, entry.orgMaterialId, entry.name);
      return;
    }
    if (entry.source === "team") {
      const parts = teamRefParts(entry.ref);
      const targetTeam = entry.teamId || parts?.teamId;
      const targetItem = entry.teamItemId || parts?.itemId;
      if (targetTeam && targetItem) {
        void loadTeamPreview(targetTeam, targetItem, entry.name);
        return;
      }
    }
    void loadPreview(entry);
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

  async function downloadOrg(entry: LibraryEntry) {
    if (!entry.orgId || !entry.orgMaterialId) return;
    try {
      await api.orgDownload(entry.orgId, entry.orgMaterialId, entry.name);
    } catch (cause) {
      notify(friendlyError(cause, "下载失败，请重试"), "error");
    }
  }

  function openMenu(event: ReactMouseEvent<HTMLButtonElement>, entry: LibraryEntry) {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 184;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    setMenu({ entry, x: left, y: rect.bottom + 6, triggerTop: rect.top });
  }

  useLayoutEffect(() => {
    if (!menu) return;
    const node = menuRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const margin = 8;
    let x = menu.x;
    let y = menu.y;
    if (rect.right > window.innerWidth - margin)
      x = Math.max(margin, window.innerWidth - margin - rect.width);
    if (rect.bottom > window.innerHeight - margin) {
      const above = menu.triggerTop - 6 - rect.height;
      y = above >= margin ? above : Math.max(margin, window.innerHeight - margin - rect.height);
    }
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y });
  }, [menu]);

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

  function toggleChecked(entry: LibraryEntry) {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(entry.ref)) next.delete(entry.ref);
      else next.add(entry.ref);
      return next;
    });
  }

  function toggleBatchMode() {
    setMenu(null);
    setChecked(new Set());
    setBatchMode((current) => !current);
  }

  function toggleAllChecked() {
    setChecked(allChecked ? new Set() : new Set(selectableEntries.map((entry) => entry.ref)));
  }

  async function favoriteChecked() {
    if (batchBusy || !favoriteTargets.length) return;
    const target = !favoriteTargets.every((entry) => entry.favorite);
    setBatchBusy(true);
    try {
      for (const entry of favoriteTargets) {
        if (entry.favorite !== target) await api.favorite(entry.ref, target);
      }
      setSelected((current) => current && favoriteTargets.some((entry) => entry.ref === current.ref)
        ? { ...current, favorite: target } : current);
      notify(target ? "已收藏 " + favoriteTargets.length + " 项" : "已取消收藏 " + favoriteTargets.length + " 项");
      refresh();
    } catch (cause) {
      notify(friendlyError(cause, "批量收藏失败，请重试"), "error");
    } finally {
      setBatchBusy(false);
    }
  }

  function startBatchDelete() {
    if (batchBusy || !deleteTargets.length) return;
    setDialogError("");
    setDialog({ kind: "batchDelete", entries: deleteTargets });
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
        setTeamDirectory(false);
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
      } else if (dialog.kind === "batchDelete" && dialog.entries?.length) {
        const removed: LibraryEntry[] = [];
        for (const entry of dialog.entries) {
          if (entry.source === "personal") {
            await api.delete(entry.ref);
            removed.push(entry);
          } else if (entry.source === "team" && entry.canEdit) {
            const parts = teamRefParts(entry.ref);
            await api.teamRemove(
              entry.teamId || parts?.teamId || teamId,
              entry.teamItemKind || parts?.kind || "file",
              entry.teamItemId || parts?.itemId || "",
            );
            removed.push(entry);
          }
        }
        const refs = new Set(removed.map((entry) => entry.ref));
        if (selected && refs.has(selected.ref)) {
          setSelected(null);
          setPreview(null);
          setPreviewError("");
        }
        setChecked(new Set());
        setPicked((current) => {
          const next = new Map(current);
          refs.forEach((ref) => next.delete(ref));
          return next;
        });
        notify("已删除 " + removed.length + " 项资料");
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

  async function openTeamMembers(targetTeamId?: string) {
    const id = targetTeamId ?? teamId;
    if (!id) return;
    setMemberTeamId(id);
    setTeamMembersOpen(true);
    setMemberError("");
    setMemberBusy(true);
    try {
      setTeamMembers(await api.teamMembers(id));
    } catch (cause) {
      setMemberError(friendlyError(cause, "成员列表加载失败"));
    } finally {
      setMemberBusy(false);
    }
  }

  async function addTeamMember() {
    if (!memberTeamId || !memberName.trim() || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.setTeamMember(memberTeamId, memberName.trim(), memberRole);
      setMemberName("");
      setTeamMembers(await api.teamMembers(memberTeamId));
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
    if (!memberTeamId || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.setTeamMember(memberTeamId, member.username, role);
      setTeamMembers(await api.teamMembers(memberTeamId));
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
    if (!memberTeamId || memberBusy) return;
    setMemberBusy(true);
    setMemberError("");
    try {
      await api.removeTeamMember(memberTeamId, member.id);
      setTeamMembers(await api.teamMembers(memberTeamId));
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
      const uploaded = await api.teamUpload(task.teamId, task.folderId, task.uploadId, task.token, task.name);
      setUploads((current) =>
        current.map((item) =>
          item.uploadId === task.uploadId
            ? { ...item, status: "done", loaded: item.size, entryId: uploaded.teamItemId }
            : item,
        ),
      );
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
      setUploadCollapsed(false);
      setUploads((current) => [...current, ...tasks]);
      for (const task of tasks) await runTeamUpload(task);
    } catch (cause) {
      notify(friendlyError(cause, "选择上传文件失败"), "error");
    }
  }

  async function openUploaded(task: UploadTask) {
    if (!task.entryId) return;
    try {
      await api.teamOpen(task.teamId, task.entryId, task.name);
    } catch (cause) {
      notify(friendlyError(cause, "打开失败，请重试"), "error");
    }
  }

  function dismissUploads() {
    setUploads([]);
    setUploadCollapsed(false);
  }

  function goCrumb(id: string) {
    if (id === "__search" || id === "__current") return;
    setSelected(null);
    setPreview(null);
    setPreviewError("");
    setMenu(null);
    if (id === "__teams") {
      setTeamDirectory(true);
      setTeamFolderId("");
      setQuery("");
      setTypeFilter("");
      setUploads([]);
      return;
    }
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
    if (source === "org") {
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

  const mainTab: "recent" | "mine" | "team" = source === "recent" ? "recent" : source === "team" || source === "org" ? "team" : "mine";
  const typeView = !picker && Boolean(typeFilter);
  const isRecentList = !picker && !typeView && source === "recent";
  const inTeamDirectory = mainTab === "team" && teamDirectory && !typeView;
  const crumbs = useMemo(() => {
    const base = list.breadcrumbs;
    let result: LibraryBreadcrumb[];
    if (searching) result = [...(browseArtifacts ? base : base.slice(0, 1)), { id: "__search", name: "搜索结果" }];
    else result = base;
    if (mainTab === "team" && !teamDirectory) return [{ id: "__teams", name: "全部" }, ...result];
    return result;
  }, [list.breadcrumbs, searching, selected, browseArtifacts, mainTab, teamDirectory]);
  const empty = source === "team" && !props.signedIn
    ? ["登录后查看团队资料", "登录 Steplume 账号后，可查看并管理团队共享文件。"]
    : source === "team" && props.signedIn && !searching && teams.length === 0 && orgLibraries.length === 0
      ? ["还没有加入团队", "创建或加入团队后，可在这里查看团队资料。"]
      : !searching && typeFilter
        ? ["当前类型下没有资料", "换个文件类型，或再次点击当前类型取消筛选。"]
        : browseArtifacts && parent && !searching
          ? ["此目录还没有本地产物", "任务的文件成果保存后会出现在这里。"]
          : emptyCopy(source, searching);
  const searchPlaceholder =
    source === "personal" ? "搜索当前文件夹"
      : source === "artifacts" ? (parent ? "搜索此目录中的文件" : "搜索文件、任务或计划")
        : source === "team" ? "搜索当前文件夹"
          : source === "org" ? "搜索当前资料库"
            : "搜索当前列表";
  const showCrumbbar = !inTeamDirectory && (Boolean(selected) || crumbs.length > 1 || source === "team" || source === "org");
  const selectedTeam = teams.find((team) => team.id === teamId);
  const teamRole = teamView?.role ?? selectedTeam?.role;
  const canTeamWrite = teamRole === "admin" || teamRole === "editor";
  const canTeamAdmin = teamRole === "admin";
  const memberTeam = teams.find((team) => team.id === memberTeamId);
  const memberTeamRole = memberTeam?.role ?? (teamView && teamId === memberTeamId ? teamView.role : undefined);
  const canManageMemberTeam = memberTeamRole === "admin";
  const readonly = selected?.source === "artifact" || selected?.source === "team" || selected?.source === "org";
  const selectedTitle = selected ? fileDisplayTitle(selected.name) : "";
  const previewTextMode = selected ? previewTextKind(preview?.name || selected.name) : "";
  const previewMedia = selected ? previewMediaKind(preview?.name || selected.name) : "";
  const previewLeft = selected ? previewAlignLeft(preview?.name || selected.name) : false;
  const previewMediaUrl = useMemo(() => {
    if (!preview || !previewMedia) return "";
    try {
      const view = preview.buffer instanceof Uint8Array ? preview.buffer : new Uint8Array(preview.buffer);
      const ext = fileExtension(preview.name || selected?.name || "");
      const mime = PREVIEW_MEDIA_MIME[ext] || (previewMedia === "audio" ? "audio/*" : "video/*");
      const data = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
      return URL.createObjectURL(new Blob([data], { type: mime }));
    } catch {
      return "";
    }
  }, [preview, previewMedia, selected?.name]);
  useEffect(() => () => {
    if (previewMediaUrl) URL.revokeObjectURL(previewMediaUrl);
  }, [previewMediaUrl]);
  const viewerBuffer = useMemo(() => {
    if (!preview) return null;
    const view = preview.buffer instanceof Uint8Array ? preview.buffer : new Uint8Array(preview.buffer);
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }, [preview]);
  const previewText = useMemo(() => {
    if (!preview || !previewTextMode) return "";
    try {
      const view = preview.buffer instanceof Uint8Array ? preview.buffer : new Uint8Array(preview.buffer);
      return new TextDecoder("utf-8").decode(view).replace(/^\uFEFF/, "");
    } catch {
      return "";
    }
  }, [preview, previewTextMode]);
  const markdownSource = useMemo(
    () => (previewTextMode === "markdown" ? stripMatchingHeading(previewText, selectedTitle) : ""),
    [previewTextMode, previewText, selectedTitle],
  );
  useEffect(() => {
    if (!selected || !preview || preview.size === 0 || previewBusy || previewError || previewTextMode || previewMedia) return;
    const target = viewerWrapRef.current;
    if (!target) return;
    let cancelled = false;
    let attached: ShadowRoot | null = null;
    let cleanup: (() => void) | undefined;
    const sync = () => {
      if (cancelled) return;
      const host = target.querySelector<HTMLElement>(".lib-viewer-host");
      const root = host?.shadowRoot ?? null;
      if (!root) {
        cleanup?.();
        cleanup = undefined;
        attached = null;
        return;
      }
      if (root !== attached) {
        cleanup?.();
        attached = root;
        cleanup = installLibraryViewerStyles(root);
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(target, { childList: true, subtree: true });
    const timer = window.setInterval(sync, 120);
    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearInterval(timer);
      cleanup?.();
    };
  }, [selected?.ref, preview, previewBusy, previewError, previewTextMode, previewMedia]);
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
  const favoriteMenuButton = (entry: LibraryEntry) => (
    <button type="button" onClick={() => { void toggleFavorite(entry); setMenu(null); }}>
      {entry.favorite ? "取消收藏" : "收藏"}
    </button>
  );
  const previewPath = crumbs.map((crumb) => crumb.name).join(" / ") || (selected ? entrySourceLabel(selected) : "");
  const previewActions = selected && (
    <>
      {preview && preview.size > 0 && !previewBusy && !previewError && !previewTextMode && !previewMedia && (
        <div className="lib-preview-zoom" role="group" aria-label="预览缩放">
          <button type="button" title="缩小" aria-label="缩小" onClick={() => void viewerRef.current?.zoomOut()}>−</button>
          <button type="button" title="放大" aria-label="放大" onClick={() => void viewerRef.current?.zoomIn()}>＋</button>
          <button type="button" title="适应窗口" aria-label="适应窗口" onClick={() => void viewerRef.current?.resetZoom()}>适应</button>
        </div>
      )}
      {selected.source === "team" && (
        <>
          <button type="button" className="lib-btn lib-btn-sm" onClick={() => void downloadTeam(selected)}>
            下载
          </button>
          <button type="button" className="lib-btn lib-btn-sm lib-favorite-btn"
            aria-label={selected.favorite ? "取消收藏" : "收藏"} title={selected.favorite ? "取消收藏" : "收藏"}
            onClick={() => void toggleFavorite(selected)}>
            <FavoriteIcon favorite={selected.favorite} />
          </button>
        </>
      )}
      {selected.source === "org" && (
        <button type="button" className="lib-btn lib-btn-sm" onClick={() => void downloadOrg(selected)}>
          下载
        </button>
      )}
      {selected.source !== "team" && selected.source !== "org" && (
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
          <button type="button" className="lib-btn lib-btn-sm lib-favorite-btn" disabled={selected.kind === "folder"}
            aria-label={selected.favorite ? "取消收藏" : "收藏"} title={selected.favorite ? "取消收藏" : "收藏"}
            onClick={() => void toggleFavorite(selected)}>
            <FavoriteIcon favorite={selected.favorite} />
          </button>
        </>
      )}
    </>
  );
  const listHead = (
    <div
      className={
        "lib-list-head" +
        (source === "recent" || source === "favorites" ? " refs" : "") +
        (source === "team" || source === "org" ? " team" : "") +
        (batchMode ? " batching" : "") +
        (picker ? " picking" : "")
      }
    >
      {batchMode && (
        <input
          type="checkbox"
          className="lib-row-check"
          aria-label="全选当前列表"
          checked={allChecked}
          disabled={!selectableEntries.length}
          ref={(node) => { if (node) node.indeterminate = checked.size > 0 && !allChecked; }}
          onChange={toggleAllChecked}
        />
      )}
      <span>名称</span>
      <span>
        {source === "team"
          ? "所有者 / 文件夹权限"
          : source === "org"
            ? "版本 / 更新时间"
            : typeView || source === "recent" ? "位置" : source === "favorites" ? "来源位置" : "修改时间"}
      </span>
      <span>
        {source === "team"
          ? "修改时间"
          : source === "org"
            ? "文件大小"
            : typeView ? "修改时间" : source === "recent" ? "访问时间" : source === "favorites" ? "收藏时间" : browseArtifacts ? "大小 / 状态" : "大小"}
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
          <MaskIcon icon="composer/picker-search" />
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
                  <span className="lib-picker-name" title={entry.name}>
                    <LibraryTypeIcon entry={entry} />
                    <span>{entry.name}</span>
                  </span>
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
    <section className={"library-page" + (picker ? " picker" : "") + (!picker && selected && !searching ? " previewing" : "")}>
      <header className="lib-page-head">
        <h1>资料库</h1>
        {!inTeamDirectory && (
        <div className="lib-head-actions">
          <label className="lib-search">
            <MaskIcon icon="composer/picker-search" />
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
          {!searching && !selected && source !== "org" && selectableEntries.length > 0 && (
            <button
              type="button"
              className={"lib-btn lib-batch-toggle" + (batchMode ? " active" : "")}
              aria-pressed={batchMode}
              title={batchMode ? "退出批量操作" : "批量操作"}
              onClick={toggleBatchMode}
            >
              <MaskIcon icon="sidebar/batch" className="lib-btn-icon" />
              {batchMode ? "退出批量" : "批量操作"}
            </button>
          )}
          {(source === "personal" || (source === "team" && teamView)) && (
            <>
              {(source === "personal" || canTeamWrite) && (
                <button type="button" className="lib-btn lib-btn-dark lib-new-btn"
                  onClick={() => { if (source === "team") startTeamFolder(); else startDialog("folder"); }}>
                  <MaskIcon icon="composer/composer-add" className="lib-btn-icon" />
                  新建
                </button>
              )}
              {(source === "personal" || canTeamWrite) && (
                <button type="button" className="lib-btn lib-btn-dark lib-upload-btn"
                  onClick={() => { if (source === "team") void pickTeamUploads(); else void importFiles(); }}>
                  <MaskIcon icon="library/upload" className="lib-btn-icon" />
                  上传文件
                </button>
              )}
              {source === "team" && (
                <button type="button" className="lib-btn" onClick={() => void openTeamMembers()}>
                  成员
                </button>
              )}
            </>
          )}
        </div>
        )}
      </header>

      <div className="lib-nav">
        <div className="lib-tabs lib-tabs-primary" role="tablist" aria-label="资料库范围">
          {([
            ["recent", "最近"],
            ["mine", "我的"],
            ["team", "团队资料"],
          ] as const).map(([value, label]) => (
            <button key={value} type="button" role="tab" className="lib-tab" aria-selected={!typeView && mainTab === value}
              onClick={() => switchMainTab(value)}>{label}</button>
          ))}
        </div>
        <div className="lib-tabs lib-tabs-types" role="group" aria-label="文件类型">
          {libTypeFilters.map((item) => (
            <button key={item.value} type="button" className="lib-tab" aria-pressed={typeFilter === item.value}
              onClick={() => toggleTypeFilter(item.value)}>{item.label}</button>
          ))}
        </div>
        {mainTab === "mine" && (
          <div className="lib-tabs lib-tabs-scope" role="group" aria-label="我的资料范围">
            {([
              ["personal", "个人资料"],
              ["artifacts", "本地产物"],
              ["favorites", "收藏"],
            ] as const).map(([value, label]) => (
              <button key={value} type="button" className="lib-tab" aria-pressed={source === value}
                onClick={() => { if (source !== value || parent || query) selectSource(value); }}>{label}</button>
            ))}
          </div>
        )}
      </div>

      <div className="lib-workspace">
        <main className={"lib-content" + (!searching && selected ? " previewing" : "")}>
          {inTeamDirectory ? (
            <div className="lib-team-directory">
              {!props.signedIn ? (
                <div className="lib-list-empty">
                  <div className="lib-empty-box">
                    <h3>登录后查看团队资料</h3>
                    <p>登录 Steplume 账号后，可查看并管理团队共享文件。</p>
                    {props.onLogin && (
                      <div className="lib-state-actions">
                        <button type="button" className="lib-btn lib-btn-dark" onClick={props.onLogin}>登录</button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {teamsLoading && <p className="lib-status-line">正在加载团队…</p>}
                  {teamsError && !/无法访问 Steplume 连接器服务/.test(teamsError) && (
                    <div className="lib-inline-error">
                      <div className="lib-ie-mark" aria-hidden="true">!</div>
                      <div className="lib-ie-body">
                        <h3>团队列表加载失败</h3>
                        <p>{teamsError}</p>
                        <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => setTeamVersion((value) => value + 1)}>重试</button>
                      </div>
                    </div>
                  )}
                  {orgLibrariesError && !/无法访问 Steplume 连接器服务/.test(orgLibrariesError) && (
                    <div className="lib-inline-error">
                      <div className="lib-ie-mark" aria-hidden="true">!</div>
                      <div className="lib-ie-body">
                        <h3>学校组织资料加载失败</h3>
                        <p>{orgLibrariesError}</p>
                        <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => setOrgLibraryVersion((value) => value + 1)}>重试</button>
                      </div>
                    </div>
                  )}
                  <div className="lib-team-grid">
                    <button type="button" className="lib-team-card lib-team-card-create" onClick={() => startDialog("createTeam")}>
                      <img className="lib-team-card-create-icon" src="./illustrations/team-card-new.png" alt="" draggable={false} />
                      <b>新建团队资料</b>
                    </button>
                    {teams.map((team) => {
                      const menuOpen = teamMenuId === team.id;
                      return (
                        <article className="lib-team-card lib-team-card-team" key={team.id}>
                          <button type="button" className="lib-team-card-open" title={teamCardTitle(team)} onClick={() => selectTeam(team)}>
                            <span className="lib-team-card-copy">
                              <span className="lib-team-card-icon"><img src="./illustrations/team-card-icon.png" alt="" draggable={false} /></span>
                              <b>{team.name}</b>
                              <small>{teamCardMeta(team)}</small>
                            </span>
                            <span className="lib-team-card-art" aria-hidden="true">
                              <img src="./illustrations/team-card-decor.png" alt="" draggable={false} />
                            </span>
                          </button>
                          <div className="lib-team-card-more">
                            <button type="button" className="lib-team-more-btn" aria-label={team.name + " 更多操作"} title="更多操作"
                              aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setTeamMenuId(menuOpen ? undefined : team.id)}>
                              <MaskIcon icon="sidebar/more" className="lib-team-more-icon" />
                            </button>
                            {menuOpen && (
                              <div className="lib-team-more-menu" role="menu">
                                <button type="button" role="menuitem" onClick={() => {
                                  setTeamMenuId(undefined);
                                  void openTeamMembers(team.id);
                                }}>成员管理</button>
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                    {orgLibraries.map((org) => (
                      <button key={"org-" + org.id} type="button" className="lib-team-card lib-team-card-org"
                        title={org.name + (org.path ? " · " + org.path : "")} onClick={() => selectOrgLibrary(org)}>
                        <span className="lib-team-card-copy">
                          <span className="lib-team-card-icon"><OrgGlyph /></span>
                          <b>{org.name}</b>
                          <small>{orgCardMeta(org)}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : <>
          {source === "team" && props.signedIn && teamsLoading && (
            <p className="lib-status-line">正在加载团队…</p>
          )}
          {source === "team" && props.signedIn && teamsError && !/无法访问 Steplume 连接器服务/.test(teamsError) && (
            <div className="lib-inline-error">
              <div className="lib-ie-mark" aria-hidden="true">!</div>
              <div className="lib-ie-body">
                <h3>团队列表加载失败</h3>
                <p>{teamsError}</p>
                <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => setTeamVersion((value) => value + 1)}>重试</button>
              </div>
            </div>
          )}
          {source === "org" && orgLibrariesError && !/无法访问 Steplume 连接器服务/.test(orgLibrariesError) && (
            <div className="lib-inline-error">
              <div className="lib-ie-mark" aria-hidden="true">!</div>
              <div className="lib-ie-body">
                <h3>学校组织资料加载失败</h3>
                <p>{orgLibrariesError}</p>
                <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => setOrgLibraryVersion((value) => value + 1)}>重试</button>
              </div>
            </div>
          )}
          {selected && !searching ? (
            <header className="lib-preview-bar">
              <div className="lib-preview-bar-inner">
                <div className="lib-preview-location">
                  <button type="button" className="lib-preview-back" aria-label="返回列表" title="返回列表" onClick={closePreview}>
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor"
                      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m12 4.5-5.5 5.5L12 15.5" />
                    </svg>
                  </button>
                  <span className="lib-preview-bar-title" title={previewPath}>{previewPath}</span>
                </div>
                <div className="lib-preview-actions">{previewActions}</div>
              </div>
            </header>
          ) : (
            <div className={"lib-crumbbar" + (showCrumbbar ? "" : " hidden")}>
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
            </div>
          )}

          {source === "team" && uploads.length > 0 && (
            <div className={"lib-upload-panel" + (uploadCollapsed ? " collapsed" : "")}>
              <header className="lib-upload-head">
                <div className="lib-upload-title">
                  <b>上传文件</b>
                  <span className="lib-upload-count">
                    {uploads.filter((item) => item.status === "done").length}/{uploads.length}
                  </span>
                </div>
                <div className="lib-upload-controls">
                  <button type="button" className="lib-upload-icon-btn"
                    aria-label={uploadCollapsed ? "展开上传文件" : "收起上传文件"}
                    aria-expanded={!uploadCollapsed}
                    title={uploadCollapsed ? "展开" : "收起"}
                    onClick={() => setUploadCollapsed((value) => !value)}>
                    <svg className="lib-upload-chevron" viewBox="0 0 20 20" width="20" height="20" fill="none"
                      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 7.5 5 5 5-5" />
                    </svg>
                  </button>
                  <button type="button" className="lib-upload-icon-btn" aria-label="关闭上传文件" title="关闭"
                    onClick={dismissUploads}>
                    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor"
                      strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                      <path d="M2 2l8 8M10 2l-8 8" />
                    </svg>
                  </button>
                </div>
              </header>
              {!uploadCollapsed && (
                <div className="lib-upload-body">
                  {uploads.map((task) => {
                    const iconKind = libraryIconKindFromText("file", task.name, "");
                    const percent = task.size
                      ? Math.round(Math.min(1, task.loaded / task.size) * 100)
                      : task.status === "done" ? 100 : 0;
                    const statusText =
                      task.status === "failed"
                        ? "上传中断"
                        : task.status === "done"
                          ? "已上传"
                          : task.status === "waiting"
                            ? "等待上传"
                            : "文件上传中 " + percent + "%";
                    return (
                      <div className={"lib-upload-row" + (task.status === "done" ? " done" : "")} key={task.uploadId}>
                        <span className={"lib-ftype lib-ftype-" + iconKind} aria-hidden="true">
                          <img src={"./illustrations/library-" + iconKind + ".png"} alt="" draggable={false} />
                        </span>
                        <div className="lib-upload-row-copy">
                          <span className="lib-upload-name" title={task.name}>{task.name}</span>
                          <span
                            className={"lib-upload-state" + (task.status === "failed" ? " error" : "")}
                            title={task.status === "failed" ? task.error || "上传中断" : undefined}
                          >
                            {task.status === "uploading" && <i className="lib-upload-spinner" aria-hidden="true" />}
                            {statusText}
                          </span>
                        </div>
                        {task.status === "done" && (
                          <button type="button" className="lib-upload-open" aria-label={"打开 " + task.name} title="打开"
                            onClick={() => void openUploaded(task)}>
                            <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor"
                              strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M8 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16h9a1.5 1.5 0 0 0 1.5-1.5V12" />
                              <path d="M11.5 3.5h5v5M16.5 3.5l-7 7" />
                            </svg>
                          </button>
                        )}
                        {task.status === "failed" && (
                          <button type="button" className="lib-upload-retry" onClick={() => void runTeamUpload(task)}>
                            重新上传
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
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
              ) : typedEntries.length === 0 ? (
                <div className="lib-list-empty">
                  <div className="lib-empty-box">
                    <h3>{empty[0]}</h3>
                    <p>{empty[1]}</p>
                    <button type="button" className="lib-btn" onClick={() => setQuery("")}>清除搜索</button>
                  </div>
                </div>
              ) : (
                <div className="lib-search-results">
                  {typedEntries.map((entry) => (
                    <button type="button" className="lib-result-item" key={entry.ref} onClick={() => openEntry(entry)}>
                      <LibraryTypeIcon entry={entry} />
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

          {!error && !loading && !searching && !selected && (source === "org" || typedEntries.length > 0) && (
            <div className="lib-list">
              {listHead}
              {typedEntries.length > 0 ? (
                typedEntries.map((entry) => (
                  <div className={"lib-file-row" + (source === "recent" || source === "favorites" ? " refs" : "") + (source === "team" || source === "org" ? " team" : "") + (batchMode ? " batching" : "") + (checked.has(entry.ref) ? " selected" : "")} key={entry.ref}>
                    {batchMode && (
                      <input
                        type="checkbox"
                        className="lib-row-check"
                        aria-label={"选择 " + entry.name}
                        checked={checked.has(entry.ref)}
                        disabled={entry.source === "org"}
                        title={entry.source === "org" ? "只读资料不可批量操作" : undefined}
                        onChange={() => toggleChecked(entry)}
                      />
                    )}
                    <button type="button" className="lib-file-cell" onClick={() => openEntry(entry)}>
                      <LibraryTypeIcon entry={entry} />
                      <span className="lib-file-name">
                        <b>{entry.name}</b>
                      </span>
                    </button>
                    <span className="lib-cell-muted">
                      {typeView
                        ? (entry.source === "personal" ? (entry.detail || "个人资料") : entrySourceLabel(entry))
                        : source === "team"
                          ? (entry.kind === "folder"
                            ? (entry.canEdit ? "可编辑" : "只读")
                            : (entry.createdByName || "—"))
                          : source === "org"
                            ? "v" + (entry.orgVersion ?? 1) + " · " + dateText(entry.updated)
                            : source === "recent" || source === "favorites" ? entrySourceLabel(entry) : dateText(entry.updated)}
                    </span>
                    <span className="lib-cell-muted">
                      {typeView
                        ? dateText(entry.updated)
                        : source === "team"
                          ? dateText(entry.updated)
                          : source === "org"
                            ? sizeText(entry.size)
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
                        <button type="button" className="lib-btn" onClick={() => void importFiles()}>↑ 上传文件</button>
                        <button type="button" className="lib-btn lib-btn-dark" onClick={() => startDialog("folder")}>＋ 新建</button>
                      </div>
                    )}
                    {source === "team" && !props.signedIn && props.onLogin && (
                      <div className="lib-state-actions">
                        <button type="button" className="lib-btn lib-btn-dark" onClick={props.onLogin}>登录</button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {!searching && selected && (
            <div className={"lib-doc" + (previewTextMode ? " text-preview" : " embed-preview") + (previewLeft ? " align-left" : "")}>
              <div className="lib-preview-content-head">
                <header className="lib-doc-head">
                  <div className="lib-doc-head-copy">
                    <h2 title={selected.name}>{selectedTitle}</h2>
                    <p className="lib-doc-meta">
                      <span>{entrySourceLabel(selected)}</span>
                      {selected.source === "team" && selected.createdByName && (
                        <><i>/</i><span>{selected.createdByName}</span></>
                      )}
                      {selected.source === "org" && selected.orgVersion ? (
                        <><i>/</i><span>v{selected.orgVersion}</span></>
                      ) : null}
                      {selected.size > 0 && <><i>/</i><span>{sizeText(selected.size)}</span></>}
                      <i>/</i><span>更新于 {dateText(selected.updated)}</span>
                      {readonly && <span className="lib-readonly-tag">只读预览</span>}
                    </p>
                  </div>
                </header>
              </div>
              <div className={"lib-preview-content" + (previewTextMode ? " text-preview" : " embed-preview")}>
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
                        <button type="button" className="lib-btn lib-btn-dark lib-btn-sm" onClick={() => retryPreview(selected)}>重试</button>
                        {selected.source === "org" ? (
                          <button type="button" className="lib-btn lib-btn-sm" onClick={() => void downloadOrg(selected)}>下载</button>
                        ) : (
                          <button type="button" className="lib-btn lib-btn-sm" onClick={() => void openDefault(selected)}>默认应用打开</button>
                        )}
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
                {!previewBusy && !previewError && preview && preview.size > 0 && previewTextMode && (
                  <div className="lib-text-preview">
                    {previewTextMode === "markdown" ? (
                      <div className="lib-article-markdown">
                        <Markdown
                          skipHtml
                          remarkPlugins={[remarkGfm]}
                          components={{
                            a: ({ href, children }) => href
                              ? <a href={href} onClick={(event) => {
                                  event.preventDefault();
                                  if (/^https?:\/\//i.test(href)) void window.desk.openReplyLink(href).catch(() => undefined);
                                }}>{children}</a>
                              : <span>{children}</span>,
                            img: ({ alt }) => alt ? <span className="lib-article-image-alt">{alt}</span> : null,
                            table: ({ children }) => <div className="lib-article-table-wrap" tabIndex={0}><table>{children}</table></div>,
                          }}
                        >{markdownSource}</Markdown>
                      </div>
                    ) : (
                      <pre className="lib-article-plain">{previewText}</pre>
                    )}
                  </div>
                )}
                {!previewBusy && !previewError && preview && preview.size > 0 && previewMedia && previewMediaUrl && (
                  <div className={"lib-media-preview " + previewMedia}>
                    {previewMedia === "audio" ? (
                      <audio className="lib-media-audio" controls preload="metadata" src={previewMediaUrl} />
                    ) : (
                      <video className="lib-media-video" controls preload="metadata" playsInline src={previewMediaUrl} />
                    )}
                  </div>
                )}
                {!previewBusy && !previewError && preview && preview.size > 0 && !previewTextMode && !previewMedia && viewerBuffer && (
                  <div className="lib-viewer" ref={viewerWrapRef}>
                    <FileViewer
                      ref={viewerRef}
                      className="lib-viewer-host"
                      buffer={viewerBuffer}
                      filename={preview.name}
                      options={{ theme: "light", locale: "zh-CN", toolbar: false, styleIsolation: "shadow" }}
                      style={{ width: "100%", height: "100%" }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
          </>}
        </main>
      </div>

      {batchMode && checked.size > 0 && !inTeamDirectory && (
        <div className="lib-batch-bar">
          <span className="lib-batch-count">已选 <b>{checked.size}</b> 项</span>
          <div className="lib-batch-actions">
            <button type="button" className="lib-batch-btn lib-favorite-btn" disabled={batchBusy || !favoriteTargets.length}
              aria-label={allFavorite ? "取消收藏" : "收藏"} title={allFavorite ? "取消收藏" : "收藏"}
              onClick={() => void favoriteChecked()}><FavoriteIcon favorite={allFavorite} /></button>
            {!isRecentList && (
              <button type="button" className="lib-batch-btn" disabled={batchBusy || !deleteTargets.length}
                onClick={startBatchDelete}>
                <MaskIcon icon="sidebar/delete" className="lib-btn-icon" />
                删除
              </button>
            )}
          </div>
        </div>
      )}

      {menu && (
        <div className="lib-menu" ref={menuRef} style={{ left: menu.x, top: menu.y }}>
          {menu.entry.source === "org" ? (
            menu.entry.kind !== "folder" && (
              <button type="button" onClick={() => { void downloadOrg(menu.entry); setMenu(null); }}>下载</button>
            )
          ) : menu.entry.source === "team" ? (
            <>
              {menu.entry.kind !== "folder" && (
                <>
                  <button type="button" onClick={() => { void downloadTeam(menu.entry); setMenu(null); }}>下载</button>
                  <button type="button" onClick={() => { void openDefault(menu.entry); setMenu(null); }}>默认应用打开</button>
                  {favoriteMenuButton(menu.entry)}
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
                  {favoriteMenuButton(menu.entry)}
                </>
              )}
              {menu.entry.source === "personal" && (
                <>
                  <button type="button" onClick={() => startDialog("rename", menu.entry)}>重命名</button>
                  <button type="button" onClick={() => startDialog("move", menu.entry)}>移动到</button>
                  {!isRecentList && (
                    <button type="button" className="danger" onClick={() => startDialog("delete", menu.entry)}>删除</button>
                  )}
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
            <header className="lib-dialog-head">
              <h3>
                {dialog.kind === "folder" || dialog.kind === "teamFolder" ? "新建文件夹"
                  : dialog.kind === "rename" || dialog.kind === "teamRename" ? "重命名"
                    : dialog.kind === "move" || dialog.kind === "teamMove" ? "移动到文件夹"
                      : dialog.kind === "delete" ? "删除资料"
                        : dialog.kind === "teamRemove" ? "移除团队资料"
                          : dialog.kind === "batchDelete" ? "删除所选资料"
                            : dialog.kind === "createTeam" ? "创建团队空间"
                              : "共享到团队资料"}
              </h3>
              <button type="button" className="lib-dialog-close" aria-label="关闭" disabled={dialogBusy}
                onClick={() => setDialog(null)}>×</button>
            </header>
            {dialog.kind === "delete" || dialog.kind === "teamRemove" || dialog.kind === "batchDelete" ? (
              <>
                <p>
                  {dialog.kind === "batchDelete"
                    ? "将删除所选的 " + (dialog.entries?.length ?? 0) + " 项资料，删除后无法恢复。"
                    : dialog.kind === "teamRemove"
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
                  <span>目标团队</span>
                  <SecuritySelect label="目标团队" value={shareTeamId} disabled={dialogBusy || !shareTeams.length}
                    options={shareTeams.length ? shareTeams.map((team) => ({ value: team.id, label: team.name })) : [{ value: "", label: "没有可写入的团队" }]}
                    onChange={(next) => {
                      if (!next) return;
                      setShareTeamId(next);
                      setShareFolderId("");
                      setShareUploadId(crypto.randomUUID());
                      void loadShareFolders(next);
                    }} />
                </div>
                <div className="lib-field">
                  <span>目标文件夹</span>
                  <SecuritySelect label="目标文件夹" value={shareFolderId} disabled={dialogBusy}
                    options={[
                      { value: "", label: "团队根目录" },
                      ...shareFolders.map((folder) => ({
                        value: folder.id,
                        label: "　".repeat(teamFolderDepth(shareFolders, folder.id)) + folder.name,
                      })),
                    ]}
                    onChange={(next) => {
                      setShareFolderId(next);
                      setShareUploadId(crypto.randomUUID());
                    }} />
                </div>
              </>
            ) : dialog.kind === "move" || dialog.kind === "teamMove" ? (
              <div className="lib-field">
                <span>目标位置</span>
                {moveRootAllowed || moveFolders.length > 0 ? (
                  <SecuritySelect label="目标位置" value={dialogMove} disabled={dialogBusy}
                    options={[
                      ...(moveRootAllowed ? [{ value: "", label: moveRootLabel }] : []),
                      ...moveFolders.map((folder) => ({
                        value: folder.id,
                        label: "　".repeat(folder.depth) + folder.name,
                      })),
                    ]}
                    onChange={setDialogMove} />
                ) : (
                  <div className="lib-move-empty">没有可移动到的位置</div>
                )}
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
            {dialogError && <div className="lib-form-err">{dialogError}</div>}
            <div className="lib-dialog-actions">
              <button type="button" className="lib-btn" disabled={dialogBusy} onClick={() => setDialog(null)}>取消</button>
              <button
                type="button"
                className={
                  "lib-btn " +
                  (dialog.kind === "delete" || dialog.kind === "teamRemove" || dialog.kind === "batchDelete" ? "lib-btn-danger" : "lib-btn-dark")
                }
                disabled={
                  dialogBusy ||
                  (dialog.kind !== "delete" &&
                    dialog.kind !== "teamRemove" &&
                    dialog.kind !== "batchDelete" &&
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
                  : dialog.kind === "delete" || dialog.kind === "batchDelete"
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

      {teamMembersOpen && memberTeam && (
        <div
          className="lib-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !memberBusy) setTeamMembersOpen(false);
          }}
        >
          <section className="lib-dialog lib-members-dialog" role="dialog" aria-modal="true" aria-label="团队成员">
            <header className="lib-dialog-head">
              <h3>团队成员 · {memberTeam.name}</h3>
              <button type="button" className="lib-dialog-close" aria-label="关闭" disabled={memberBusy}
                onClick={() => setTeamMembersOpen(false)}>×</button>
            </header>
            <p>管理员管理团队及全部文件，编辑者上传和整理自己创建的内容，查看者可浏览、预览和下载。</p>
            {memberError && <div className="lib-form-err">{memberError}</div>}
            <div className="lib-member-list">
              {teamMembers.map((member) => (
                <div className="lib-member-row" key={member.id}>
                  <span>{member.username}</span>
                  <SecuritySelect className="lib-member-role" label={"成员角色 " + member.username} value={member.role}
                    disabled={!canManageMemberTeam || memberBusy || member.id === memberTeam.ownerId}
                    options={[{ value: "admin", label: "管理员" }, { value: "editor", label: "编辑者" }, { value: "viewer", label: "查看者" }]}
                    onChange={(next) => void changeTeamMember(member, next as LibraryTeamRole)} />
                  {canManageMemberTeam && member.id !== memberTeam.ownerId && (
                    <button type="button" className="lib-btn lib-btn-sm" disabled={memberBusy} onClick={() => void removeTeamMember(member)}>
                      移除
                    </button>
                  )}
                </div>
              ))}
              {teamMembers.length === 0 && !memberBusy && <div className="lib-team-note">还没有成员</div>}
            </div>
            {canManageMemberTeam && (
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
                <SecuritySelect className="lib-member-role" label="新成员角色" value={memberRole}
                  options={[{ value: "viewer", label: "查看者" }, { value: "editor", label: "编辑者" }, { value: "admin", label: "管理员" }]}
                  onChange={(next) => setMemberRole(next as LibraryTeamRole)} />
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
