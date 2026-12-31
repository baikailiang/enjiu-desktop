import { createServer, type Socket } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
export type ToolExecutor = (
  id: string,
  name: string,
  args: Record<string, unknown>,
  session?: string,
) => Promise<string>;

export type ToolBridge = {
  pipe: string;
  key: string;
  rebind: (execute: ToolExecutor) => void;
  close: () => Promise<void>;
};

export async function listenTools(
  initialExecute: ToolExecutor,
  options: {
    /** 工具在等待用户回复时的最长空闲时间；超时后丢弃该通道。 */
    idleTimeoutMs?: number;
  } = {},
): Promise<ToolBridge> {
  let execute = initialExecute;
  const key = randomBytes(32).toString("hex"),
    pipe = "\\\\.\\pipe\\steplume-" + randomUUID(),
    idleTimeoutMs = Math.max(125_000, options.idleTimeoutMs ?? 0);
  const sockets = new Set<Socket>(),
    work = new Set<Promise<void>>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (sockets.size > 8) {
      socket.destroy();
      return;
    }
    socket.setEncoding("utf8");
    socket.setTimeout(idleTimeoutMs, () => socket.destroy());
    let data = "",
      received = false;
    socket.on("data", (chunk) => {
      if (received) return;
      data += chunk;
      if (data.length > 500000) {
        socket.destroy();
        return;
      }
      if (!data.includes("\n")) return;
      received = true;
      async function handle() {
        try {
          const req = JSON.parse(data);
          if (
            req.key !== key ||
            typeof req.id !== "string" ||
            !req.id ||
            req.id.length > 256 ||
            !req.args ||
            typeof req.args !== "object"
          )
            throw Error("工具请求无效");
          const value = await execute(req.id, req.name, req.args,
            typeof req.session === "string" ? req.session : undefined);
          socket.end(JSON.stringify({ value }));
        } catch (e) {
          socket.end(
            JSON.stringify({
              error: e instanceof Error ? e.message : "工具失败",
            }),
          );
        }
      }
      const task = handle();
      work.add(task);
      void task.finally(() => work.delete(task));
    });
  });
  await new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(
      { path: pipe, readableAll: false, writableAll: false },
      () => {
        server.off("error", bad);
        ok();
      },
    );
  });
  return {
    pipe,
    key,
    rebind(next: ToolExecutor) {
      execute = next;
    },
    async close() {
      const closing = new Promise<void>((ok) => server.close(() => ok()));
      for (const s of sockets) s.destroy();
      await closing;
      await Promise.allSettled(work);
    },
  };
}
