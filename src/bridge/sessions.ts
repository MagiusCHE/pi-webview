// Reading pi sessions for the header dropdown (no LLM).
// Sessions live in ~/.pi/agent/sessions/--<workspace>--/*.jsonl
// (docs/session-format.md of pi). The first record is the header with
// {type:"session", id, cwd, name?}.

import { constants as bufferConstants } from "node:buffer";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
  existsSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import type { SessionInfo, CliFlags, SessionSettings } from "../ide/protocol.ts";
import { compactHistoryEntry } from "../ide/agent-stop.ts";
import { samePath, isWindowsPath } from "../ide/paths.ts";
import { createJsonlParser } from "./jsonl.ts";

export function defaultSessionDir(): string {
  return join(homedir(), ".pi", "agent", "sessions");
}

export function listSessions(
  dir: string = defaultSessionDir(),
  workspace?: string,
): SessionInfo[] {
  let projectDirs: string[];
  try {
    projectDirs = readdirSync(dir);
  } catch {
    return [];
  }

  // Prefer the project folder encoded by pi. On Windows, path casing and
  // separators can differ between the IDE, the session header, and the folder
  // created from path.resolve(). If no encoded folder matches, scan the other
  // project folders too and let the session header cwd decide below.
  if (workspace) {
    const matching = projectDirs.filter((d) => projectFolderMatches(d, workspace));
    if (matching.length > 0) projectDirs = matching;
  }

  const out: SessionInfo[] = [];
  for (const proj of projectDirs) {
    const projPath = join(dir, proj);
    let files: string[];
    try {
      files = readdirSync(projPath);
    } catch {
      continue; // not a project folder
    }
    const decodedWorkspace = decodeProjectFolder(proj);
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const path = join(projPath, f);
      const info = getSessionInfo(path);
      // Filter by workspace using Windows path semantics when appropriate.
      // The cwd header is authoritative when folder-name encoding differs.
      if (
        workspace &&
        !samePath(info.cwd, workspace) &&
        !samePath(decodedWorkspace, workspace)
      ) {
        continue;
      }
      out.push(info);
    }
  }

  out.sort(
    (a, b) =>
      (b.lastActivity ?? b.mtime ?? 0) - (a.lastActivity ?? a.mtime ?? 0) ||
      a.path.localeCompare(b.path),
  );
  return out;
}

// Read launch settings in the same pass, but never send them to the picker.
interface SessionMetadata {
  info: SessionInfo;
  cliFlags?: CliFlags;
  settings?: SessionSettings;
  historyPrefix?: { since: string; entries: unknown[] };
}

const infoCache = new Map<string, SessionMetadata>();

function sessionMetadata(path: string): SessionMetadata {
  const info: SessionInfo = { path };
  if (!path) return { info };
  try {
    const { mtimeMs, size } = statSync(path);
    const hit = infoCache.get(path);
    if (hit && hit.info.mtime === mtimeMs && hit.info.sizeBytes === size) return hit;
    info.mtime = mtimeMs;
    info.sizeBytes = size;
    const metadata = readSessionInfo(info);
    infoCache.set(path, metadata);
    return metadata;
  } catch {
    // Keep an already decoded header, but never cache a failed read or use
    // potentially superseded permissions from an incomplete scan.
    infoCache.delete(path);
    return { info };
  }
}

// Updated info of ONE session (to update the name/title at turn end without
// re-reading all files).
export function getSessionInfo(path: string): SessionInfo {
  return sessionMetadata(path).info;
}

/** Only use a disk prefix for the session confirmed by Pi's get_state. */
export function sessionHistoryPrefix(path: string, sessionId: string) {
  const metadata = sessionMetadata(path);
  return metadata.info.id === sessionId ? metadata.historyPrefix : undefined;
}

/** Resolves a public session id without exposing filesystem paths to the UI URL. */
export function sessionPathForId(
  id: string,
  dir: string = defaultSessionDir(),
): string | undefined {
  return listSessions(dir).find((session) => session.id === id)?.path;
}

// Renames a session (also non-current) by appending a session_info entry to
// the jsonl file — the same format pi uses (appendSessionInfo): the last name
// wins. The name is sanitized like in pi (no newlines, trim).
export function renameSessionFile(path: string, name: string): void {
  const sanitized = name.replace(/[\r\n]+/g, " ").trim();
  if (!sanitized) throw new Error("empty session name");
  if (
    !path.endsWith(".jsonl") ||
    !appendSessionEntry(path, {
      type: "session_info",
      id: randomUUID(),
      name: sanitized,
    })
  ) {
    throw new Error("session not found");
  }
}

// Deletes the session file and invalidates the cache.
export function deleteSessionFile(path: string): void {
  if (!path.endsWith(".jsonl")) throw new Error("invalid path");
  if (!existsSync(path)) return; // already gone: idempotent
  unlinkSync(path);
  infoCache.delete(path);
}

// A session can exceed V8's maximum string length. Frame bytes incrementally
// so only one JSONL record (not the whole conversation) needs to fit in a string.
function scanSessionLines(path: string, visit: (line: string) => void): void {
  const parser = createJsonlParser(visit);
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);
      if (!bytes) break;
      parser.push(buffer.subarray(0, bytes));
    }
    parser.flush();
  } finally {
    closeSync(fd);
  }
}

function parseSessionLine(line: string): Record<string, unknown> | undefined {
  if (!line.trim()) return;
  try {
    const entry: unknown = JSON.parse(line);
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      return entry as Record<string, unknown>;
    }
  } catch {
    // Pi ignores malformed records, including a partially written tail.
  }
  return undefined;
}

function readSessionInfo(info: SessionInfo): SessionMetadata {
  const metadata: SessionMetadata = { info };
  // Pi serializes get_entries as ONE string, even across compactions. For files
  // that could exceed that limit, retain only the UI's compact entry graph.
  const history: unknown[] | undefined =
    (info.sizeBytes ?? 0) >= bufferConstants.MAX_STRING_LENGTH ? [] : undefined;
  let cursor: string | undefined;
  let prefixLength = 0;
  const nodes = new Map<
    string,
    { parentId?: string; model?: { provider: string; id: string } }
  >();
  let leafId: string | undefined;
  let count = 0;
  let compactionCount = 0;
  let lastActivity: number | undefined;
  let lastEventAt: number | undefined;
  scanSessionLines(info.path, (line) => {
    const entry = parseSessionLine(line);
    if (!entry) return;
    if (entry.type !== "session" && typeof entry.timestamp === "string") {
      const eventTs = Date.parse(entry.timestamp);
      if (Number.isFinite(eventTs)) lastEventAt = eventTs;
    }
    if (entry.type === "compaction") compactionCount++;

    if (entry.type === "session") {
      info.id = typeof entry.id === "string" ? entry.id : undefined;
      info.cwd = typeof entry.cwd === "string" ? entry.cwd : undefined;
    } else if (entry.type === "session_info" && typeof entry.name === "string") {
      // last name wins (including a possible clear)
      info.name = entry.name;
    } else if (entry.type === "custom") {
      if (entry.customType === CLI_FLAGS_CUSTOM_TYPE) {
        metadata.cliFlags = entry.data as CliFlags;
      } else if (entry.customType === SESSION_SETTINGS_CUSTOM_TYPE) {
        metadata.settings = entry.data as SessionSettings;
      }
    } else if (entry.type === "message") {
      count++;
      const ts = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      if (Number.isFinite(ts)) lastActivity = Math.max(lastActivity ?? 0, ts);
      if (info.firstMessage === undefined) {
        const m = entry.message as { role?: string; content?: unknown } | undefined;
        if (m?.role === "user") {
          const text = userText(m.content);
          if (text) info.firstMessage = text;
        }
      }
    }

    const id = typeof entry.id === "string" ? entry.id : undefined;
    if (entry.type !== "session" && id) {
      if (history) {
        history.push(compactHistoryEntry(entry));
        // Anchor to a Pi-owned entry: trailing settings or renames may have
        // been appended by the host and be unknown to the running process.
        if (entry.type === "message" || entry.type === "compaction") {
          cursor = id;
          prefixLength = history.length;
        }
      }
      const parentId = typeof entry.parentId === "string" ? entry.parentId : undefined;
      let model: { provider: string; id: string } | undefined;
      if (
        entry.type === "model_change" &&
        typeof entry.provider === "string" &&
        typeof entry.modelId === "string"
      ) {
        model = { provider: entry.provider, id: entry.modelId };
      } else if (entry.type === "message") {
        const message = entry.message as
          { role?: string; provider?: string; model?: string } | undefined;
        if (
          message?.role === "assistant" &&
          typeof message.provider === "string" &&
          typeof message.model === "string"
        ) {
          model = { provider: message.provider, id: message.model };
        }
      }
      nodes.set(id, { ...(parentId ? { parentId } : {}), ...(model ? { model } : {}) });
      leafId = id;
    }
  });
  if (history && cursor) {
    history.length = prefixLength;
    metadata.historyPrefix = { since: cursor, entries: history };
  }
  for (let id = leafId; id;) {
    const node = nodes.get(id);
    if (!node) break;
    nodes.delete(id); // Stop on a cyclic parent chain in a damaged session.
    if (node.model) {
      info.model = node.model;
      break;
    }
    id = node.parentId;
  }
  if (count > 0) info.messageCount = count;
  if (lastActivity !== undefined) info.lastActivity = lastActivity;
  if (lastEventAt !== undefined) info.lastEventAt = lastEventAt;
  info.compactionCount = compactionCount;
  return metadata;
}

/** Returns the model saved on the session's active branch, if any. */
export function readSessionModel(
  path: string,
): { provider: string; id: string } | undefined {
  return getSessionInfo(path).model;
}

/** Forces pi to honor the saved model instead of silently using a default. */
export function sessionModelArgs(path: string): string[] {
  const model = path ? readSessionModel(path) : undefined;
  return model ? ["--provider", model.provider, "--model", model.id] : [];
}

function userText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const text = content
      .map((b) => (b as { type?: string; text?: string }).text ?? "")
      .join(" ")
      .trim();
    return text;
  }
  return "";
}

// Fork of a session into the current folder — replicates pi's
// SessionManager.forkFrom (docs/session-format.md, dist/core/session-manager.js):
// new session with updated header (workspace cwd, parentSession → source) and
// copy of the non-header entries.
//
// NOTE: the folder name uses - as path separator (same limitation as pi:
// paths with dashes do not round-trip).
export function forkSession(
  sourcePath: string,
  workspace: string,
  dir: string = defaultSessionDir(),
): { path: string } {
  return { path: writeSessionCopy(sourcePath, workspace, dir, "fork") };
}

// Move of a session into another workspace: the conversation is copied with
// the new workspace header and the original file is removed, so the session
// stops appearing under its old workspace instead of being duplicated.
// The copy keeps the original's parent: pointing at the removed file would
// leave a dangling reference.
export function moveSession(
  sourcePath: string,
  workspace: string,
  dir: string = defaultSessionDir(),
): { path: string } {
  const before = statSync(sourcePath);
  const path = writeSessionCopy(sourcePath, workspace, dir, "move");
  try {
    // A terminating pi or a second window could still have appended entries.
    const after = statSync(sourcePath);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new Error("source session changed during the move");
    }
    unlinkSync(sourcePath);
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  }
  infoCache.delete(sourcePath);
  return { path };
}

function writeSessionCopy(
  sourcePath: string,
  workspace: string,
  dir: string,
  action: "fork" | "move",
): string {
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  const projDir = join(dir, encodeProjectFolder(workspace));
  mkdirSync(projDir, { recursive: true });
  const fileTimestamp = timestamp.replace(/[:.]/g, "-");
  const newPath = join(projDir, `${fileTimestamp}_${id}.jsonl`);

  // Keep partial copies out of session discovery. Only publish a complete,
  // flushed file, even if a large copy runs out of disk space midway.
  const staging = `${newPath}.tmp`;
  const fd = openSync(staging, "wx", 0o600);
  try {
    try {
      let hasHeader = false;
      scanSessionLines(sourcePath, (line) => {
        const entry = parseSessionLine(line);
        if (!hasHeader) {
          if (!line.trim()) return;
          if (entry?.type !== "session")
            throw new Error("invalid source session (no header)");
          hasHeader = true;
          line = JSON.stringify({
            ...entry,
            version: entry.version ?? 3,
            id,
            timestamp,
            cwd: workspace,
            parentSession: action === "fork" ? sourcePath : entry.parentSession,
          });
        } else if (entry?.type === "session") {
          throw new Error("invalid source session (duplicate header)");
        } else if (
          entry?.type === "custom" &&
          entry.customType === SESSION_SETTINGS_CUSTOM_TYPE &&
          entry.data &&
          typeof entry.data === "object"
        ) {
          // Session-scoped browser grants never transfer to a new session.
          delete (entry.data as Record<string, unknown>).browserToolPermissions;
          line = JSON.stringify(entry);
        }
        // Preserve other lines, including unknown records, without collecting
        // the conversation or re-serializing large tool results and images.
        writeFileSync(fd, line + "\n");
      });
      if (!hasHeader) throw new Error("invalid source session (no header)");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staging, newPath);
    return newPath;
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

function projectFolderMatches(folder: string, workspace: string): boolean {
  const target = encodeProjectFolder(workspace);
  if (folder === target) return true;
  if (isWindowsPath(workspace) && folder.toLowerCase() === target.toLowerCase()) {
    return true;
  }
  return samePath(decodeProjectFolder(folder), workspace);
}

export function decodeProjectFolder(name: string): string | null {
  if (!name.startsWith("--") || !name.endsWith("--")) return null;
  const inner = name.slice(2, -2);
  if (!inner) return null;
  return "/" + inner.replace(/-/g, "/");
}

// The folder name encodes the workspace with - as separator (same convention
// as pi): on Windows : and \ become - too (--C--proj--, like pi's real
// folders); on Linux it is the same as replace('/', '-'). The round-trip is
// not faithful (pi's limit): matching uses the exact target.
export function encodeProjectFolder(path: string): string {
  const inner = path.replace(/[/\\:]/g, "-").replace(/^-+/, "");
  return `--${inner}--`;
}

// --- per-session custom entries (settings block 3 + session settings) -------
// Saved as a CUSTOM ENTRY in the session jsonl file (NOT in settings, which
// would grow for every session): same format as pi.appendCustomEntry
// ({type:"custom", customType:"...", data:{...}}). Custom entries have no
// role → history ignores them. The LAST entry wins.

const CLI_FLAGS_CUSTOM_TYPE = "pi-webview-cli-flags";
const SESSION_SETTINGS_CUSTOM_TYPE = "pi-webview-session-settings";

// Find the current leaf from the tail. Byte framing keeps UTF-8 characters
// intact across blocks and avoids reading the preceding conversation.
function sessionTail(fd: number, size: number) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fragments: Buffer[] = [];
  let needsNewline = false;

  const entryId = (first: Buffer) => {
    const line = fragments.length
      ? Buffer.concat([first, ...fragments.reverse()])
      : first;
    fragments.length = 0;
    const entry = parseSessionLine(line.toString("utf8"));
    return entry?.type !== "session" && typeof entry?.id === "string"
      ? entry.id
      : undefined;
  };

  for (let end = size; end > 0;) {
    const length = Math.min(end, buffer.length);
    const start = end - length;
    for (let offset = 0; offset < length;) {
      const bytes = readSync(fd, buffer, offset, length - offset, start + offset);
      if (!bytes) throw new Error("SESSION_TAIL_CHANGED");
      offset += bytes;
    }
    if (end === size) needsNewline = buffer[length - 1] !== 10;
    const block = buffer.subarray(0, length);
    let lineEnd = length;
    for (let newline = block.lastIndexOf(10); newline >= 0;) {
      const parentId = entryId(block.subarray(newline + 1, lineEnd));
      if (parentId) return { parentId, needsNewline };
      lineEnd = newline;
      newline = newline > 0 ? block.lastIndexOf(10, newline - 1) : -1;
    }
    if (lineEnd > 0) fragments.push(Buffer.from(block.subarray(0, lineEnd)));
    end = start;
  }
  return { parentId: entryId(Buffer.alloc(0)), needsNewline };
}

/** Appends to an existing session without materializing a new/empty one. */
function appendSessionEntry(path: string, entry: Record<string, unknown>): boolean {
  if (!path) return false;
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDWR | fsConstants.O_APPEND);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  try {
    const size = fstatSync(fd).size;
    const { parentId, needsNewline } = sessionTail(fd, size);
    if (fstatSync(fd).size !== size) throw new Error("SESSION_TAIL_CHANGED");
    const record = {
      ...entry,
      ...(parentId ? { parentId } : {}),
      timestamp: new Date().toISOString(),
    };
    appendFileSync(fd, (needsNewline ? "\n" : "") + JSON.stringify(record) + "\n");
    return true;
  } finally {
    infoCache.delete(path);
    closeSync(fd);
  }
}

function appendSessionCustomEntry(path: string, customType: string, data: unknown) {
  return appendSessionEntry(path, {
    type: "custom",
    customType,
    data,
    id: randomUUID().slice(0, 8),
  });
}

/** reads the session's active CLI flags (the last custom entry wins) */
export function readSessionCliFlags(path: string): CliFlags {
  return structuredClone(sessionMetadata(path).cliFlags ?? {});
}

/** Returns false only if the session file does not exist yet. */
export function writeSessionCliFlags(path: string, flags: CliFlags): boolean {
  return appendSessionCustomEntry(path, CLI_FLAGS_CUSTOM_TYPE, flags);
}

// --- per-session webview settings (notifications override) -------------------

/** Per-session overrides are saved INSIDE the session file so deleting the
 *  session also deletes its browser grants and notification override. */
export function readSessionSettings(path: string): SessionSettings {
  return structuredClone(sessionMetadata(path).settings ?? {});
}

/** replaces the session's settings (full replace: last entry wins; an empty
 *  object removes every override → back to the defaults) */
export function writeSessionSettings(path: string, settings: SessionSettings): void {
  try {
    appendSessionCustomEntry(path, SESSION_SETTINGS_CUSTOM_TYPE, settings);
  } catch {
    // Per-session UI preferences remain best effort.
  }
}
