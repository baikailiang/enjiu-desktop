export interface FileOverwriteEntry {
  id: string;
  action: "overwrite" | "delete";
  taskTitle: string;
  path: string;
  at: number;
  approval: "pending" | "approved" | "denied" | "authorized";
  state: "pending" | "prepared" | "failed" | "overwritten" | "deleted" | "restored";
  restoredAt?: number;
}
