import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { validateWebUrl } from "../web-assistant";

function httpDestination(raw: string) {
  try {
    const parsed = new URL(validateWebUrl(raw).url);
    if (parsed.protocol === "http:") return parsed;
  } catch {}
}

function tunnelDestination(raw: string) {
  // CONNECT supplies only an authority. Do not accept URL userinfo, paths or query strings here.
  if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+):[0-9]{1,5}$/i.test(raw)) return;
  try { return new URL(validateWebUrl("https://" + raw).url); }
  catch { return; }
}

function relay(req: IncomingMessage, res: ServerResponse, target: URL, signal: AbortSignal) {
  const headers: IncomingHttpHeaders = { ...req.headers, host: target.host };
  delete headers["proxy-authorization"];
  delete headers["proxy-connection"];
  const upstream = request(target, { method: req.method, headers, signal }, reply => {
    res.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(res);
  });
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  res.once("close", () => upstream.destroy());
  req.pipe(upstream);
}

export async function startWebProxy(allowed: ReadonlySet<string>, signal: AbortSignal,
  siteAllowed: (host: string) => boolean = () => true) {
  signal.throwIfAborted();
  const sockets = new Set<Socket>();
  const blocked = new Set<string>();
  const remember = (target: URL) => {
    if (blocked.size < 20) blocked.add(target.origin);
  };
  const server = createServer((req, res) => {
    const target = httpDestination(req.url ?? "");
    if (!target || !allowed.has(target.origin) || !siteAllowed(target.hostname)) {
      if (target) remember(target);
      res.writeHead(403, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" })
        .end("This site has not been approved for this task.");
      return;
    }
    relay(req, res, target, signal);
  });
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  server.on("connection", track);
  server.on("connect", (req, client, initial) => {
    const target = tunnelDestination(req.url ?? "");
    if (!target || !allowed.has(target.origin) || !siteAllowed(target.hostname)) {
      if (target) remember(target);
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const remote = connect({
      host: target.hostname.replace(/^\[|\]$/g, ""), port: Number(target.port || 443),
    });
    track(remote);
    client.once("error", () => remote.destroy());
    client.once("close", () => remote.destroy());
    remote.once("error", () => client.destroy());
    remote.once("close", () => client.destroy());
    remote.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (initial.length) remote.write(initial);
      client.pipe(remote).pipe(client);
    });
  });
  const close = () => {
    signal.removeEventListener("abort", close);
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    signal.throwIfAborted();
    const address = server.address();
    if (!address || typeof address === "string") throw Error("无法启动网页访问代理");
    return {
      url: "http://127.0.0.1:" + address.port,
      close,
      clearBlocked: () => blocked.clear(),
      blockedOrigins: () => [...blocked],
    };
  } catch (error) {
    close();
    throw error;
  }
}
