import { existsSync, readdirSync, statSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import type { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { harness, type HarnessBindings, type HarnessOptions } from "./adapter";
import { listenTools, type ToolBridge } from "./broker";

export type ManagedToolExecutor = (
  id: string,
  name: string,
  args: Record<string, unknown>,
  session?: string,
) => Promise<string>;

export interface ManagedRuntime {
  id: string;
  key: string;
  session: string;
  harness: DeepSeekHarness;
  broker: ToolBridge;
  bindings: HarnessBindings;
  createdAt: number;
  disposed: boolean;
  dispose: () => Promise<void>;
}

export interface AcquireRuntimeInput {
  key: string;
  session: string;
  createOptions: (pipe: string, key: string, bindings: HarnessBindings) => Omit<HarnessOptions, "bindings">;
  execute: ManagedToolExecutor;
  bindings: { session: string; tools: string[]; ask: (message: string, kind: "approval" | "question") => Promise<string> };
}

export interface AcquireRuntimeResult {
  runtime: ManagedRuntime;
  reused: boolean;
  mode: "cold" | "warm" | "reuse";
  spawnMs: number;
  initializeMs: number;
}

const MAX_IDLE_RUNTIMES = 1;
const IDLE_RETENTION_MS = 3 * 60 * 1000;
const MEMORY_PRESSURE_RSS_BYTES = 1.5 * 1024 * 1024 * 1024;
const MEMORY_PRESSURE_FREE_BYTES = 256 * 1024 * 1024;

function fileCacheStats(dir: string) {
  try {
    if (!existsSync(dir)) return { files: 0, bytes: 0 };
    let files = 0;
    let bytes = 0;
    const stack = [dir];
    while (stack.length) {
      const current = stack.pop()!;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const path = join(current, entry.name);
        if (entry.isDirectory()) stack.push(path);
        else if (entry.isFile()) {
          files++;
          bytes += statSync(path).size;
        }
      }
    }
    return { files, bytes };
  } catch {
    return { files: 0, bytes: 0 };
  }
}

export class RuntimeManager {
  private idle?: { runtime: ManagedRuntime; timer: ReturnType<typeof setTimeout> };
  private closing = false;
  private warmCacheReady = false;
  private pressureTimer?: ReturnType<typeof setInterval>;

  constructor() {
    this.pressureTimer = setInterval(() => this.releaseUnderMemoryPressure(), 30_000);
    this.pressureTimer.unref?.();
  }

  markWarmupReady(ready: boolean) {
    this.warmCacheReady = ready;
  }

  compileCacheStatus(compileCache?: string) {
    return compileCache ? fileCacheStats(compileCache) : { files: 0, bytes: 0 };
  }

  memoryPressure() {
    return process.memoryUsage().rss > MEMORY_PRESSURE_RSS_BYTES || freemem() < MEMORY_PRESSURE_FREE_BYTES;
  }

  releaseUnderMemoryPressure() {
    if (this.idle && this.memoryPressure()) void this.disposeIdle();
  }

  hasIdle() {
    return Boolean(this.idle);
  }

  private clearIdleTimer() {
    if (this.idle) clearTimeout(this.idle.timer);
  }

  private async disposeIdle() {
    const idle = this.idle;
    if (!idle) return;
    this.idle = undefined;
    this.clearIdleTimer();
    await idle.runtime.dispose().catch(() => undefined);
  }

  private async createRuntime(input: AcquireRuntimeInput) {
    const bindings: HarnessBindings = { current: null };
    let executor: ManagedToolExecutor = async () => {
      throw Error("执行环境尚未绑定当前任务");
    };
    let broker: ToolBridge | undefined;
    let instance: DeepSeekHarness | undefined;
    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      bindings.current = null;
      executor = async () => {
        throw Error("执行环境已释放");
      };
      broker?.rebind(executor);
      await Promise.allSettled([instance?.close(), broker?.close()]);
    };
    const id = `${input.session}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      broker = await listenTools((callId, name, args, caller) => executor(callId, name, args, caller), {
        idleTimeoutMs: 16 * 60_000,
      });
      const options = input.createOptions(broker.pipe, broker.key, bindings);
      const spawnStart = performance.now();
      instance = await harness({ ...options, bindings });
      const spawnMs = performance.now() - spawnStart;
      const initializeStart = performance.now();
      await instance.start();
      const initializeMs = performance.now() - initializeStart;
      const runtime: ManagedRuntime = {
        id,
        key: input.key,
        session: input.session,
        harness: instance,
        broker,
        bindings,
        createdAt: Date.now(),
        disposed: false,
        dispose,
      };
      return { runtime, spawnMs, initializeMs };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async acquire(input: AcquireRuntimeInput): Promise<AcquireRuntimeResult> {
    if (this.closing) throw Error("应用正在退出");
    const idle = this.idle;
    if (idle && idle.runtime.key === input.key && idle.runtime.session === input.session && !idle.runtime.disposed) {
      if (this.memoryPressure()) {
        await this.disposeIdle();
      } else {
        this.clearIdleTimer();
        this.idle = undefined;
        const runtime = idle.runtime;
        this.bind(runtime, input);
        return { runtime, reused: true, mode: "reuse", spawnMs: 0, initializeMs: 0 };
      }
    }
    await this.disposeIdle();
    const created = await this.createRuntime(input);
    this.bind(created.runtime, input);
    const mode = this.warmCacheReady ? "warm" : "cold";
    return {
      runtime: created.runtime,
      reused: false,
      mode,
      spawnMs: created.spawnMs,
      initializeMs: created.initializeMs,
    };
  }

  private bind(runtime: ManagedRuntime, input: AcquireRuntimeInput) {
    let executor = input.execute;
    runtime.bindings.current = {
      session: input.bindings.session,
      tools: input.bindings.tools,
      ask: input.bindings.ask,
    };
    runtime.broker.rebind((callId, name, args, caller) => executor(callId, name, args, caller));
  }

  rebindExecutor(runtime: ManagedRuntime, execute: ManagedToolExecutor) {
    runtime.broker.rebind((callId, name, args, caller) => execute(callId, name, args, caller));
  }

  async release(runtime: ManagedRuntime, keep: boolean) {
    runtime.bindings.current = null;
    runtime.broker.rebind(async () => {
      throw Error("执行环境空闲中");
    });
    if (keep && !this.closing && !runtime.disposed && !this.memoryPressure()) {
      await this.disposeIdle();
      const timer = setTimeout(() => {
        if (this.idle?.runtime === runtime) void this.disposeIdle();
      }, IDLE_RETENTION_MS);
      timer.unref?.();
      this.idle = { runtime, timer };
      return;
    }
    await runtime.dispose();
  }

  async clearIdle() {
    await this.disposeIdle();
  }

  async disposeRuntime(runtime: ManagedRuntime | undefined) {
    if (!runtime) return;
    if (this.idle?.runtime === runtime) {
      this.clearIdleTimer();
      this.idle = undefined;
    }
    await runtime.dispose();
  }

  async disposeAll() {
    this.closing = true;
    if (this.pressureTimer) clearInterval(this.pressureTimer);
    await this.disposeIdle();
  }
}
