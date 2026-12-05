import { useState } from "react";
import { InlineMessage, StatusText, friendlyError } from "./feedback";
import type { CollabApi, CollabBoardStatus, CollabProjectDetails, CollabThread } from "../../packages/contracts/collab";

const columns: Record<CollabBoardStatus, string> = {
  todo: "待开始", in_progress: "进行中", done: "已完成",
};
const statuses = Object.keys(columns) as CollabBoardStatus[];

export function CollabBoard({ api, project, reload, onOpen, onSaved }: {
  api: CollabApi;
  project: CollabProjectDetails;
  reload(): Promise<void>;
  onOpen(id: string): void;
  onSaved(card: CollabThread): void;
}) {
  const [editing, setEditing] = useState("");
  const card = project.threads.find(thread => thread.id === editing);
  const names = new Map(project.members.map(member => [member.id, member.username]));
  return <section className="collab-board" aria-label="项目看板">
    <div className="collab-board-columns">
      {statuses.map(status => {
        const cards = project.threads.filter(thread => thread.board_status === status);
        return <section key={status} className="collab-board-column" aria-label={columns[status]}>
          <h3>{columns[status]} <span>{cards.length}</span></h3>
          {cards.map(item => <article key={item.id} className="collab-board-card">
            <button type="button" className="collab-card-title" onClick={() => onOpen(item.id)}>{item.title}</button>
            <p>{names.get(item.assignee_id ?? 0) ?? "待分配"}{item.due_on && " · " + item.due_on}</p>
            {project.role !== "viewer" && <button type="button" aria-label={"编辑 " + item.title}
              aria-pressed={editing === item.id} onClick={() => setEditing(editing === item.id ? "" : item.id)}>编辑</button>}
          </article>)}
        </section>;
      })}
    </div>
    {card && project.role !== "viewer" && <CardEditor key={card.id} api={api} card={card} members={project.members}
      reload={reload} onSave={updated => { onSaved(updated); setEditing(""); }} onClose={() => setEditing("")} />}
  </section>;
}

function CardEditor({ api, card, members, reload, onSave, onClose }: {
  api: CollabApi;
  card: CollabThread;
  members: CollabProjectDetails["members"];
  reload(): Promise<void>;
  onSave(card: CollabThread): void;
  onClose(): void;
}) {
  const [base, setBase] = useState(card);
  const [status, setStatus] = useState(card.board_status);
  const [assignee, setAssignee] = useState(card.assignee_id?.toString() ?? "");
  const [due, setDue] = useState(card.due_on ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stale = card.card_version !== base.card_version;
  const next = assignee ? Number(assignee) : null;
  const noteRequired = base.assignee_id != null && next != null && next !== base.assignee_id;

  function loadLatest() {
    setBase(card);
    setStatus(card.board_status);
    setAssignee(card.assignee_id?.toString() ?? "");
    setDue(card.due_on ?? "");
    setNote("");
    setError("");
  }

  return <form className="collab-card-edit" onSubmit={event => {
    event.preventDefault();
    if (busy || stale) return;
    setBusy(true);
    setError("");
    void api.updateCard(card.id, {
      expected_version: base.card_version, board_status: status, assignee_id: next, due_on: due || null, note,
    }).then(onSave).catch(cause => {
      setError(friendlyError(cause));
      void reload().catch(() => {});
    }).finally(() => setBusy(false));
  }}>
    <h3>编辑 {card.title}</h3>
    <div className="collab-inline">
      <label>状态<select aria-label="状态" value={status} onChange={event => setStatus(event.target.value as CollabBoardStatus)}>
        {statuses.map(value => <option key={value} value={value}>{columns[value]}</option>)}
      </select></label>
      <label>负责人<select aria-label="负责人" value={assignee} onChange={event => setAssignee(event.target.value)}>
        <option value="">待分配</option>
        {members.filter(member => member.role !== "viewer").map(member =>
          <option key={member.id} value={member.id}>{member.username}</option>)}
      </select></label>
      <label>截止日期<input aria-label="截止日期" type="date" value={due} onChange={event => setDue(event.target.value)} /></label>
    </div>
    <label>交接说明
      <textarea aria-label="交接说明" value={note} required={noteRequired} maxLength={2000} rows={3}
        onChange={event => setNote(event.target.value)} placeholder="更换负责人时填写进展和未完成事项" />
    </label>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
    {stale && <StatusText tone="info">这张卡片有新版本。载入后可以重新编辑。</StatusText>}
    <div className="collab-inline">
      <button type="button" onClick={onClose}>关闭</button>
      {stale ? <button key="load-latest" type="button" onClick={event => {
        event.preventDefault();
        loadLatest();
      }}>载入最新版本</button>
        : <button key="save" type="submit" className="collab-primary" disabled={busy || (noteRequired && !note.trim())}>保存</button>}
    </div>
  </form>;
}
