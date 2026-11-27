import { useEffect, useState } from "react";
import type { Session, Snapshot } from "../../packages/contracts";
import type {
  ProjectArtifact,
  StorageUsage,
} from "../../packages/contracts/projects";
import "./project.css";

function message(e: unknown) {
  return String(e instanceof Error ? e.message : e).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}
function bytes(n: number) {
  return n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : n >= 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
}
export function StoragePanel() {
  const api = window.desk.projects;
  const [info, setInfo] = useState<StorageUsage>(),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  async function update(fn?: () => Promise<unknown>) {
    setBusy(true);
    setNotice("");
    try {
      const result = await fn?.();
      setInfo(await api.storage());
      if (typeof result === "number") setNotice("已释放 " + bytes(result));
    } catch (e) {
      setNotice(message(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update();
  }, []);
  return (
    <div className="project-storage">
      <section className="settings-card">
        <h3>独立任务文件存放位置</h3>
        <p>用于未选择工作区的新任务。已有任务和工作区继续使用原位置。</p>
        <div className="project-path">{info?.root ?? "读取中…"}</div>
        <div className="project-actions">
          <button disabled={busy} onClick={() => void update(api.openDefault)}>
            打开文件夹
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void update(api.chooseDefault)}
          >
            更改位置
          </button>
        </div>
      </section>
      <section className="settings-card">
        <h3>本地应用数据</h3>
        <p>会话、运行记录、专家、技能和设置</p>
        <div className="project-row">
          <code>{info?.data}</code>
          <strong>{info && bytes(info.applicationBytes)}</strong>
        </div>
      </section>
      <section className="settings-card">
        <h3>临时文件与缓存</h3>
        <p>
          清理上次退出后遗留的安装和发布暂存文件，保留任务成果、会话和运行中的文件。
        </p>
        <div className="project-row">
          <strong>{info ? bytes(info.cacheBytes) : "计算中…"}</strong>
          <div>
            <button disabled={busy} onClick={() => void update()}>
              刷新
            </button>{" "}
            <button
              disabled={busy || !info?.cacheBytes}
              onClick={() => void update(api.clearCache)}
            >
              清理临时文件
            </button>
          </div>
        </div>
      </section>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
export function ProjectsPage({
  state,
  refresh,
  select,
  start,
  schedules,
}: {
  state: Snapshot;
  refresh: () => Promise<Snapshot>;
  select: (s: Session) => void;
  start: (id: string) => void;
  schedules: (id: string) => void;
}) {
  const api = window.desk.projects,
    projects = state.projects ?? [];
  const [id, setId] = useState(""),
    [archive, setArchive] = useState(false),
    [tab, setTab] = useState("任务");
  const [form, setForm] = useState<"create" | "rename">(),
    [name, setName] = useState(""),
    [error, setError] = useState("");
  const [files, setFiles] = useState<ProjectArtifact[]>([]),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const project = projects.find((p) => p.id === id);
  useEffect(() => {
    let alive = true;
    if (id && tab === "成果")
      api
        .artifacts(id)
        .then((rows) => {
          if (alive) setFiles(rows);
        })
        .catch((e) => {
          if (alive) setError(message(e));
        });
    return () => {
      alive = false;
    };
  }, [id, tab, state, revision]);
  const go = (next: string) => {
    setId(next);
    setTab("任务");
    setForm(undefined);
    setError("");
    setFiles([]);
  };
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
      setRevision((r) => r + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const change = (action: Parameters<typeof api.change>[1], value?: string) =>
    void act(() => api.change(id, action, value));
  const sessions = state.sessions.filter((s) => s.projectId === id && !s.trial);
  return (
    <section className="project-page">
      <div className="project-inner">
        {project && (
          <button className="project-back" onClick={() => go("")}>
            ‹ 所有工作区
          </button>
        )}
        <header className="project-head">
          <div>
            <h1>{project?.name ?? "工作区"}</h1>
            <p>{project?.root ?? "按项目组织任务、成果和资料目录。"}</p>
          </div>
          <div className="project-actions">
            {project ? (
              <>
                <button onClick={() => void act(() => api.openProject(id))}>
                  打开文件夹
                </button>
                {project.status === "active" && (
                  <button className="primary" onClick={() => start(id)}>
                    在此新建任务
                  </button>
                )}
              </>
            ) : (
              <button
                className="primary"
                onClick={() => {
                  setForm("create");
                  setName("");
                }}
              >
                新建工作区
              </button>
            )}
          </div>
        </header>
        {error && <p role="alert">{error}</p>}
        {form && (
          <form
            className="project-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                if (form === "create") {
                  const p = await api.create(name);
                  if (!p) return;
                  go(p.id);
                } else await api.change(id, "rename", name);
                setForm(undefined);
              });
            }}
          >
            <label>
              工作区名称
              <input
                autoFocus
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：秋季采购"
              />
            </label>
            {form === "create" && (
              <p>
                选择主目录后，工作区任务可读取这里的资料，并将报告保存到「恩久成果」。
              </p>
            )}
            <div className="project-actions">
              <button type="button" onClick={() => setForm(undefined)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                {form === "create" ? "选择主目录" : "保存名称"}
              </button>
            </div>
          </form>
        )}
        {!project ? (
          <>
            <nav className="project-tabs">
              {["使用中", "已归档"].map((s, i) => (
                <button
                  key={s}
                  aria-pressed={archive === !!i}
                  onClick={() => setArchive(!!i)}
                >
                  {s}
                </button>
              ))}
            </nav>
            <div className="project-grid">
              {projects
                .filter((p) => p.status === (archive ? "archived" : "active"))
                .map((p) => (
                  <button
                    className="project-tile"
                    key={p.id}
                    onClick={() => go(p.id)}
                  >
                    <strong>{p.name}</strong>
                    <span>{p.root}</span>
                    <small>
                      {
                        state.sessions.filter((s) => s.projectId === p.id)
                          .length
                      }{" "}
                      项任务 · {new Date(p.updated).toLocaleDateString()}{" "}
                      最近活动
                    </small>
                  </button>
                ))}
            </div>
            {!projects.some(
              (p) => p.status === (archive ? "archived" : "active"),
            ) && (
              <p className="project-empty">
                {archive
                  ? "没有已归档工作区"
                  : "还没有工作区，选择一个项目文件夹开始。"}
              </p>
            )}
          </>
        ) : (
          <>
            <nav className="project-tabs">
              {["任务", "成果", "目录"].map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </nav>
            {tab === "任务" && (
              <>
                <div className="project-row">
                  <h3>项目任务</h3>
                  <button onClick={() => schedules(id)}>关联的定时工作</button>
                </div>
                {sessions.length ? (
                  sessions.map((s) => (
                    <button
                      className="project-list-item"
                      key={s.id}
                      onClick={() => select(s)}
                    >
                      {s.title}
                      <span>进入会话 ›</span>
                    </button>
                  ))
                ) : (
                  <p className="project-empty">还没有项目任务</p>
                )}
              </>
            )}
            {tab === "成果" &&
              (files.length ? (
                files.map((f) => (
                  <div className="project-list-item" key={f.id}>
                    <div>
                      <strong>
                        {f.title}.{f.format}
                      </strong>
                      <small>
                        {state.sessions.find((s) => s.id === f.session)?.title}{" "}
                        ·{" "}
                        {f.message ||
                          {
                            saved: "已保存",
                            failed: "保存失败",
                            pending: "待保存",
                          }[f.state]}
                      </small>
                    </div>
                    <div className="project-actions">
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act(() =>
                            api.artifact(
                              f.id,
                              f.state === "failed" ? "retry" : "open",
                            ),
                          )
                        }
                      >
                        {f.state === "failed" ? "重试保存" : "打开文件"}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act(() => api.artifact(f.id, "reveal"))
                        }
                      >
                        所在文件夹
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <p className="project-empty">还没有已确认的项目成果</p>
              ))}
            {tab === "目录" && (
              <>
                <section className="settings-card">
                  <h3>主目录</h3>
                  <p>读取项目资料，成果按任务保存在「恩久成果」下。</p>
                  <div className="project-row">
                    <code>{project.root}</code>
                    <button disabled={busy} onClick={() => change("relocate")}>
                      重新定位
                    </button>
                  </div>
                </section>
                <section className="settings-card">
                  <div className="project-row">
                    <h3>只读资料目录</h3>
                    <button disabled={busy} onClick={() => change("addFolder")}>
                      添加目录
                    </button>
                  </div>
                  {project.folders.map((f) => (
                    <div className="project-row" key={f.id}>
                      <code>{f.path}</code>
                      <button
                        disabled={busy}
                        onClick={() => change("removeFolder", f.id)}
                      >
                        撤销授权
                      </button>
                    </div>
                  ))}
                </section>
                <div className="project-actions">
                  <button
                    onClick={() => {
                      setName(project.name);
                      setForm("rename");
                    }}
                  >
                    重命名
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      change(
                        project.status === "active" ? "archive" : "restore",
                      )
                    }
                  >
                    {project.status === "active" ? "归档工作区" : "恢复工作区"}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "从工作区列表移除？保留磁盘文件和历史会话，关联计划将暂停。",
                        )
                      )
                        void act(async () => {
                          await api.change(id, "remove");
                          go("");
                        });
                    }}
                  >
                    从列表移除
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
