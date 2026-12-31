import { artifactLibraryRoot, type LibraryEntry, type LibraryList } from "../contracts/library";
import { artifactRef } from "./library";
import type { ProjectStorage } from "./projects";
import type { ScheduleArtifactRun } from "./schedule";

const scheduled = { ref: "scheduled", name: "定时工作" };
const rootCrumb = { id: "", name: "本地产物" };
const runTime = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  second: "2-digit", hourCycle: "h23", timeZone: "Asia/Shanghai",
});
const triggers = { scheduled: "定时执行", catchup: "补跑", manual: "手动执行", retry: "重试" };

type Artifact = ReturnType<ProjectStorage["libraryArtifacts"]>[number];
type Folder = { ref: string; name: string };
type Directory = Folder & { parent: string | null; count: number; updated: number; size: number };

function schedulePath(section: Folder, run: ScheduleArtifactRun): Folder[] {
  return [
    section,
    { ref: `${section.ref}/plan:${run.planId}`, name: run.planName },
    { ref: `${section.ref}/run:${run.id}`, name: `${runTime.format(run.startedAt)} · ${triggers[run.trigger]}` },
  ];
}

function folderPaths(item: Artifact, run?: ScheduleArtifactRun): Folder[][] {
  const workspace = item.projectId && item.projectName
    ? { ref: "workspace:" + item.projectId, name: item.projectName }
    : undefined;
  if (!run) {
    const task = { ref: "task:" + item.artifact.session, name: item.taskTitle };
    return [workspace ? [workspace, task] : [task]];
  }
  const primary = schedulePath(scheduled, run);
  if (!workspace) return [primary];
  return [primary, [workspace, ...schedulePath({ ref: workspace.ref + "/scheduled", name: scheduled.name }, run)]];
}

export function artifactDisplayName(title: string, format: string | undefined) {
  const base = String(title || "").trim();
  const ext = String(format || "").trim().replace(/^\./, "");
  if (!base || !ext) return base;
  return base.toLowerCase().endsWith("." + ext.toLowerCase()) ? base : base + "." + ext;
}

export function listLocalArtifacts(
  items: Artifact[],
  scheduleRuns: ReadonlyMap<string, ScheduleArtifactRun | null>,
  isFavorite: (ref: string) => boolean,
  folder: string | undefined,
  query: string,
  sizeOf: (artifactId: string) => number = () => 0,
): LibraryList {
  // 目录按需创建：只有真的存在定时产物时才出现「定时工作」，避免根目录挂着空分组
  const folders = new Map<string, Directory>();
  const unique = new Set<string>();
  const files = items.flatMap(item => {
    const run = scheduleRuns.get(item.run);
    if (run === null || unique.has(item.artifact.id)) return [];
    unique.add(item.artifact.id);
    const paths = folderPaths(item, run);
    const timestamp = item.createdAt || run?.startedAt || 0;
    const size = Math.max(0, sizeOf(item.artifact.id));
    for (const path of paths) {
      let parent: string | null = null;
      for (const step of path) {
        let directory = folders.get(step.ref);
        if (!directory) {
          directory = { ...step, parent, count: 0, updated: 0, size: 0 };
          folders.set(step.ref, directory);
        }
        directory.count++;
        directory.size += size;
        directory.updated = Math.max(directory.updated, timestamp);
        parent = step.ref;
      }
    }
    return [{ item, run, paths, timestamp, size }];
  }).sort((a, b) => b.timestamp - a.timestamp);
  const flatList = folder === undefined;
  const current = folder && folders.has(folder) ? folder : artifactLibraryRoot;
  const keyword = query.trim().toLowerCase();
  const isRoot = current === artifactLibraryRoot;
  const breadcrumbs = [rootCrumb];
  for (let entry = folders.get(current); entry; entry = entry.parent ? folders.get(entry.parent) : undefined) {
    breadcrumbs.splice(1, 0, { id: entry.ref, name: entry.name });
  }

  const entries: LibraryEntry[] = [];
  if (!flatList && !keyword) {
    const children = [...folders.values()].filter(item => item.parent === (isRoot ? null : current));
    children.sort((a, b) => {
      if (isRoot && a.ref !== b.ref) {
        if (a.ref === scheduled.ref) return -1;
        if (b.ref === scheduled.ref) return 1;
      }
      return b.updated - a.updated || a.name.localeCompare(b.name, "zh-CN");
    });
    entries.push(...children.map(item => ({
      ref: item.ref, source: "artifact" as const, kind: "folder" as const, name: item.name,
      size: item.size, detail: item.count + " 份产物", parent: item.parent, favorite: false, opened: 0, updated: item.updated,
    })));
  }

  for (const file of files) {
    const { item, run, paths, timestamp } = file;
    const parent = paths.find(path => path.at(-1)?.ref === current)?.at(-1)?.ref ?? null;
    if (!flatList && (keyword
      ? !isRoot && !paths.some(path => path.some(step => step.ref === current))
      : !parent)) continue;
    const { artifact } = item;
    const format = artifact.format.toUpperCase();
    const origin = run
      ? [item.projectName, run.planName, runTime.format(run.startedAt), triggers[run.trigger]]
      : [item.projectName, item.taskTitle];
    const detail = [...origin, format].filter(Boolean).join(" · ");
    if (keyword && ![artifact.title, detail, item.taskTitle, ...paths.flatMap(path => path.map(step => step.name))]
      .join(" ").toLowerCase().includes(keyword)) continue;
    const ref = artifactRef(artifact.id);
    entries.push({
      ref, source: "artifact", kind: "artifact", name: artifactDisplayName(artifact.title, artifact.format), detail, parent,
      session: artifact.session, size: file.size, favorite: isFavorite(ref), opened: 0, updated: timestamp,
      artifactFormat: artifact.format, artifactState: artifact.state,
    });
  }
  return { entries, breadcrumbs };
}
