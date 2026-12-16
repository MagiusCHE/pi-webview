// Shared `pi --mode rpc` process management between the standalone bridge and
// the IDE adapter: spawn, JSONL parsing, stdin backpressure, restart with
// backoff. (concept 0002 D3/D5)

import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { createJsonlParser, writeJsonl } from "./jsonl.ts";
import { isModelConfigError } from "./pi-config-errors.ts";
import { resolveDirectNode } from "./spawn.ts";
import { sessionHistoryPrefix } from "./sessions.ts";

export interface PiProcessOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  args?: string[];
}

/** Exit classification: "spawn" = binary not executable, "config" = pi's
 *  provider/model configuration is invalid (retrying would fail identically). */
export type PiExitKind = "spawn" | "config";

export interface PiProcessCallbacks {
  onEvent: (event: Record<string, unknown>) => void;
  onExit?: (
    code: number | null,
    signal: NodeJS.Signals | null,
    error?: string,
    kind?: PiExitKind,
  ) => void;
  /** first stdout line received: pi booted (used to re-arm fallbacks) */
  onBoot?: () => void;
  onStderr?: (line: string) => void;
  /** OSC 777 notify (turn complete etc.): the TUI shows it as a desktop
   *  notification — surface it in the UI, never as chat text */
  onNotify?: (n: { title: string; body: string }) => void;
  log?: (msg: string) => void;
}

export class PiProcess {
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private stopping = false;
  private restarts = 0;
  private sending = false;
  private queue: unknown[] = [];
  private historySession?: { path: string; id: string };
  private historyPrefixes = new Map<string, unknown[]>();
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private spawnError = false; // spawn failed: the following 'exit' event must be ignored
  private bootWatchdog: ReturnType<typeof setTimeout> | null = null;
  private booted = false; // first line from pi → boot ok, watchdog disarmed
  private stderrTail: string[] = []; // last stderr lines: exit diagnostics
  private command: string;
  private cb: PiProcessCallbacks;
  private opts: PiProcessOptions;

  // no parameter properties in the constructor: unsupported by the
  // strip-only TS of Node (src/bridge/ is run directly by Node)
  constructor(command: string, cb: PiProcessCallbacks, opts: PiProcessOptions = {}) {
    this.command = command;
    this.cb = cb;
    this.opts = opts;
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** current pi child pid (undefined while not running) — used to address
   *  the per-process startup-info file of the pi-webview extension */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    if (this.stopping || this.child) return;
    this.restartTimer = null;
    this.spawnError = false;
    this.historySession = undefined;
    this.historyPrefixes.clear();
    const args = ["--mode", "rpc", ...(this.opts.args ?? [])];
    // Windows: spawning the .cmd shim through `cmd /c` with piped stdio
    // kills pi's RPC stdin (boot ok, no requests ever read, verified 0.84.3)
    // → spawn node + cli.js directly (pi's own RpcClient pattern).
    const direct = resolveDirectNode(this.command);
    const childEnv = direct?.env
      ? { ...(this.opts.env ?? process.env), ...direct.env }
      : this.opts.env;
    const childOpts = {
      stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
      ...(childEnv ? { env: childEnv } : {}),
      ...(this.opts.cwd ? { cwd: this.opts.cwd } : {}),
    };
    const child = direct
      ? spawn(direct.node, [direct.script, ...args], childOpts)
      : process.platform === "win32"
        ? spawn("cmd", ["/c", this.command, ...args], childOpts)
        : spawn(this.command, args, childOpts);
    this.cb.log?.(
      `spawn: ${direct ? `${direct.node} ${direct.script}` : this.command} ${args.join(" ")}`,
    );
    this.child = child;
    this.booted = false;
    this.stderrTail = [];
    // A slow Windows extension load can legitimately exceed 45 seconds.
    // Keep the process alive so pending RPC reads and UI recovery can finish.
    this.bootWatchdog = setTimeout(() => {
      this.bootWatchdog = null;
      if (this.stopping || this.booted || !this.child) return;
      this.cb.log?.(`pi startup still pending after 45s; waiting for RPC readiness`);
    }, 45_000);

    child.stdin.on("error", (err) => {
      if (!this.stopping) this.cb.log?.(`stdin pi: ${err.message}`);
    });

    const parser = createJsonlParser((line) => {
      let payload: unknown;
      if (!this.booted) {
        // any line = pi alive: boot ok, watchdog disarmed
        this.booted = true;
        if (this.bootWatchdog) {
          clearTimeout(this.bootWatchdog);
          this.bootWatchdog = null;
        }
        // Only a booted process can become stable and reset crash backoff.
        this.stabilityTimer = setTimeout(() => {
          this.restarts = 0;
        }, 30_000);
        this.cb.onBoot?.();
      }
      try {
        payload = JSON.parse(line);
      } catch {
        this.cb.log?.(`riga non JSON da pi, ignorata: ${line.slice(0, 120)}`);
        return;
      }
      const event = payload as Record<string, unknown>;
      if (event.type === "response") this.handleHistoryResponse(event);
      this.cb.onEvent(event);
    });
    child.stdout.on("data", (chunk: Buffer) => parser.push(chunk));
    child.stdout.on("end", () => parser.flush());

    // stderr: OSC-aware handling. pi writes terminal notifications (OSC 777
    // notify/title, e.g. "\x1b]777;notify;π;<answer>\x07") meant for the TUI.
    // CRITICAL: the OSC has NO trailing \n — a newline-split buffer would keep
    // it stuck until another line or the stream close (i.e. only at process
    // death). Extract complete OSC sequences at the BUFFER level (they may
    // also span chunks), then emit the remaining text split by newlines.
    let stderrBuffer = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf-8");
      // complete OSC sequences anywhere in the buffer (no newline needed)
      for (;;) {
        const oscStart = stderrBuffer.indexOf("\u001b]");
        if (oscStart < 0) break;
        const after = stderrBuffer.slice(oscStart + 2);
        const termIdx = after.search(/\u0007|\u001b\\/);
        if (termIdx === -1) break; // incomplete OSC: wait for more data
        const content = after.slice(0, termIdx);
        // OSC 777 notify: internal TUI message — surface it via onNotify,
        // never as chat text
        const notifyPrefix = "777;notify;";
        if (content.startsWith(notifyPrefix)) {
          const rest = content.slice(notifyPrefix.length);
          const semi = rest.indexOf(";");
          const title = semi === -1 ? "" : rest.slice(0, semi);
          const body = semi === -1 ? rest : rest.slice(semi + 1);
          if (title || body.trim()) this.cb.onNotify?.({ title, body });
        }
        // drop the OSC, keep the surrounding text
        stderrBuffer = stderrBuffer.slice(0, oscStart) + after.slice(termIdx + 1);
      }
      // remaining buffer: newline-terminated lines
      let idx: number;
      while ((idx = stderrBuffer.indexOf("\n")) !== -1) {
        const line = stderrBuffer.slice(0, idx);
        stderrBuffer = stderrBuffer.slice(idx + 1);
        if (line.trim()) {
          this.rememberStderr(line);
          this.cb.onStderr?.(line);
        }
      }
    });
    child.stderr.on("end", () => {
      if (stderrBuffer.trim()) {
        this.rememberStderr(stderrBuffer);
        this.cb.onStderr?.(stderrBuffer);
      }
    });

    // spawn failed (e.g. ENOENT/EACCES: binary not executable): do NOT retry,
    // it will not heal itself → onExit right away with the error message
    child.on("error", (err) => {
      if (this.stopping) return;
      this.spawnError = true;
      if (this.stabilityTimer) {
        clearTimeout(this.stabilityTimer);
        this.stabilityTimer = null;
      }
      if (this.bootWatchdog) {
        clearTimeout(this.bootWatchdog);
        this.bootWatchdog = null;
      }
      this.child = null;
      this.cb.log?.(`spawn pi fallito: ${err.message}`);
      this.cb.onExit?.(null, null, err.message);
    });

    child.on("exit", (code, signal) => {
      if (this.spawnError) return; // already handled by the 'error' handler
      if (this.stabilityTimer) {
        clearTimeout(this.stabilityTimer);
        this.stabilityTimer = null;
      }
      if (this.bootWatchdog) {
        clearTimeout(this.bootWatchdog);
        this.bootWatchdog = null;
      }
      this.child = null;
      if (this.stopping) return;
      // Invalid provider/model: every retry fails identically, so the restart
      // loop must stop here and let the host fall back to the default model.
      const configError = this.stderrTail.find((line) => isModelConfigError(line));
      if (configError) {
        this.cb.log?.("pi: modello/provider inesistente — nessun retry");
        this.cb.onExit?.(code, signal, configError.trim(), "config");
        return;
      }
      this.restarts++;
      if (this.restarts > 5) {
        this.cb.log?.("pi continua a crashare — mi fermo");
        this.cb.onExit?.(code, signal);
        return;
      }
      this.cb.log?.(`pi terminato (code=${code}, signal=${signal}); restart tra 1s`);
      this.restartTimer = setTimeout(() => this.start(), 1_000);
    });
  }

  // Pi remains authoritative for the active leaf, unsaved entries and all
  // get_messages content. Only the immutable prefix of get_entries is local.
  private handleHistoryResponse(event: Record<string, unknown>): void {
    const data = event.data as Record<string, unknown> | undefined;
    if (event.command === "get_state" && event.success) {
      this.historySession =
        typeof data?.sessionFile === "string" && typeof data.sessionId === "string"
          ? { path: data.sessionFile, id: data.sessionId }
          : undefined;
    } else if (event.command === "get_entries" && typeof event.id === "string") {
      const prefix = this.historyPrefixes.get(event.id);
      if (!prefix) return;
      this.historyPrefixes.delete(event.id);
      if (event.success && Array.isArray(data?.entries)) {
        data.entries = prefix.concat(data.entries);
      }
    }
  }

  send(obj: Record<string, unknown>): void {
    if (obj.type === "switch_session" || obj.type === "new_session") {
      this.historySession = undefined;
    } else if (
      obj.type === "get_entries" &&
      obj.since === undefined &&
      typeof obj.id === "string" &&
      this.historySession
    ) {
      const { path, id } = this.historySession;
      const prefix = sessionHistoryPrefix(path, id);
      if (prefix) {
        this.historyPrefixes.set(obj.id, prefix.entries);
        obj = { ...obj, since: prefix.since };
      }
    }
    this.queue.push(obj);
    this.pump();
  }

  /** Keeps the last stderr lines: at exit they identify configuration errors. */
  private rememberStderr(line: string): void {
    this.stderrTail.push(line);
    if (this.stderrTail.length > 20) this.stderrTail.shift();
  }

  private pump(): void {
    if (this.sending || !this.child || !this.child.stdin.writable) return;
    const item = this.queue.shift();
    if (item === undefined) return;
    this.sending = true;
    const ok = writeJsonl(this.child.stdin, item);
    if (ok) {
      this.sending = false;
      this.pump();
    } else {
      this.child.stdin.once("drain", () => {
        this.sending = false;
        this.pump();
      });
    }
  }

  dispose(): void {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.stabilityTimer) {
      clearTimeout(this.stabilityTimer);
      this.stabilityTimer = null;
    }
    if (this.bootWatchdog) {
      clearTimeout(this.bootWatchdog);
      this.bootWatchdog = null;
    }
    if (this.child) {
      const pid = this.child.pid;
      if (process.platform === "win32" && pid !== undefined) {
        const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
        });
        killer.on("error", () => {});
      } else {
        this.child.kill();
      }
    }
    this.child = null;
  }
}
