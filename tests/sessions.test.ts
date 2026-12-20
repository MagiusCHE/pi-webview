import { test } from "node:test";
import assert from "node:assert/strict";
import fs, {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  utimesSync,
  readFileSync,
  readdirSync,
  statSync,
  existsSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listSessions,
  defaultSessionDir,
  forkSession,
  moveSession,
  getSessionInfo,
  encodeProjectFolder,
  readSessionModel,
  sessionModelArgs,
  sessionPathForId,
  renameSessionFile,
  deleteSessionFile,
  readSessionCliFlags,
  writeSessionCliFlags,
  readSessionSettings,
  writeSessionSettings,
} from "../src/bridge/sessions.ts";

const header = (id: string, cwd: string) =>
  JSON.stringify({ type: "session", version: "3", id, cwd });

test("sessionPathForId resolves an exact public id to its private path", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-session-id-"));
  try {
    const project = join(root, "--work-project--");
    mkdirSync(project, { recursive: true });
    const path = join(project, "session.jsonl");
    writeFileSync(path, header("session-uuid", "/work/project") + "\n");

    assert.equal(sessionPathForId("session-uuid", root), path);
    assert.equal(sessionPathForId("missing", root), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("large JSONL sessions keep their workspace, id and launch metadata without whole-file reads", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-large-"));
  const cwd = "/work/project-with-dashes";
  const project = join(root, encodeProjectFolder(cwd));
  mkdirSync(project);
  const path = join(project, "session.jsonl");
  // Put the first byte of a multibyte character immediately before a chunk
  // boundary. The last entry has no newline and must not be repaired on read.
  const start = `${header("large-id", cwd)}\r\n{"type":"message","id":"u","padding":"`;
  const middle = '","message":{"role":"user","content":"';
  const padding = "x".repeat(1024 * 1024 - Buffer.byteLength(start + middle) - 1);
  const content = [
    `${start}${padding}${middle}🎮 first\u2028line"}}`,
    "{malformed",
    "",
    '{"type":"custom","customType":"pi-webview-cli-flags","data":{"preset":"old"}}',
    '{"type":"message","id":"a","parentId":"u","timestamp":"2026-07-01T10:00:00Z","message":{"role":"assistant","provider":"p","model":"m"}}',
    '{"type":"compaction","id":"c","parentId":"a"}',
    '{"type":"custom","customType":"pi-webview-cli-flags","data":{"preset":"new"}}',
    '{"type":"custom","customType":"pi-webview-session-settings","data":{"notifications":"off"}}',
    '{"type":"session_info","id":"n","parentId":"c","name":"Tail","timestamp":"2026-07-01T11:00:00Z"}',
  ].join("\r\n");
  writeFileSync(path, content);
  // Enforce the same constraint as a file beyond V8's string limit without
  // needing a half-gigabyte fixture in the test suite.
  const wholeFile = t.mock.method(fs, "readFileSync");
  syncBuiltinESMExports();
  try {
    const sessions = listSessions(root, cwd);
    assert.equal(sessions.length, 1);
    const info = sessions[0]!;
    assert.equal(info.id, "large-id");
    assert.equal(info.cwd, cwd);
    assert.equal(info.firstMessage, "🎮 first\u2028line");
    assert.equal(info.name, "Tail");
    assert.equal(info.messageCount, 2);
    assert.equal(info.compactionCount, 1);
    assert.equal(info.lastActivity, Date.parse("2026-07-01T10:00:00Z"));
    assert.equal(info.lastEventAt, Date.parse("2026-07-01T11:00:00Z"));
    assert.equal(info.sizeBytes, Buffer.byteLength(content));
    assert.equal(sessionPathForId("large-id", root), path);
    assert.deepEqual(sessionModelArgs(path), ["--provider", "p", "--model", "m"]);
    assert.deepEqual(readSessionCliFlags(path), { preset: "new" });
    assert.deepEqual(readSessionSettings(path), { notifications: "off" });
    assert.doesNotMatch(JSON.stringify(info), /preset|notifications/);
    assert.equal(wholeFile.mock.calls.filter((c) => c.arguments[0] === path).length, 0);
    assert.equal(readFileSync(path, "utf8"), content);
  } finally {
    wholeFile.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("saving launch flags reads only the tail, preserves a split UTF-8 parent and separates a truncated record", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-flag-tail-"));
  const path = join(root, "session.jsonl");
  const brokenTail = '\r\n\r\n{"type":';
  const tailEnd = `","type":"message"}${brokenTail}`;
  const tailStart = '🎮","padding":"';
  // Put the first byte of the parent id's last character in the older block.
  const padding = "x".repeat(64 * 1024 + 1 - Buffer.byteLength(tailStart + tailEnd));
  const before = `${header("flags-id", "/work/example")}\n${"x".repeat(4 * 1024 * 1024)}\n{"id":"root-${tailStart}${padding}${tailEnd}`;
  writeFileSync(path, before);
  const wholeFile = t.mock.method(fs, "readFileSync");
  const positionalRead = t.mock.method(fs, "readSync");
  syncBuiltinESMExports();
  try {
    assert.equal(writeSessionCliFlags(path, { "session-control": true }), true);
    assert.equal(wholeFile.mock.callCount(), 0);
    assert.equal(positionalRead.mock.callCount(), 2);
    const after = readFileSync(path, "utf8");
    assert.ok(after.startsWith(before + "\n"));
    const entry = JSON.parse(after.slice(before.length + 1));
    assert.equal(entry.parentId, "root-🎮");
    assert.deepEqual(readSessionCliFlags(path), { "session-control": true });
    assert.equal(writeSessionCliFlags(path, {}), true);
    assert.deepEqual(readSessionCliFlags(path), {});
  } finally {
    wholeFile.mock.restore();
    positionalRead.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("saving launch flags on a new session defers persistence but existing write failures propagate", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-flag-save-"));
  const path = join(root, "session.jsonl");
  assert.equal(writeSessionCliFlags(path, { "session-control": true }), false);
  assert.equal(existsSync(path), false);
  writeFileSync(path, header("empty", "/work/example"));
  const append = t.mock.method(fs, "appendFileSync", () => {
    throw new Error("disk full");
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => writeSessionCliFlags(path, { "session-control": true }),
      /disk full/,
    );
    assert.equal(readFileSync(path, "utf8"), header("empty", "/work/example"));
    append.mock.restore();
    syncBuiltinESMExports();
    assert.equal(writeSessionCliFlags(path, { "session-control": true }), true);
    const entry = JSON.parse(readFileSync(path, "utf8").split("\n")[1]!);
    assert.equal(entry.parentId, undefined, "the session header is not a branch entry");
  } finally {
    append.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("saving launch flags rejects a stale parent when Pi appends concurrently", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-flag-parent-"));
  const path = join(root, "session.jsonl");
  const initial = `${header("flags-id", "/work/example")}\n{"type":"message","id":"m1"}\n`;
  const concurrent = '{"type":"message","id":"m2","parentId":"m1"}\n';
  writeFileSync(path, initial);
  const readSync = fs.readSync;
  const read = t.mock.method(fs, "readSync", (...args: Parameters<typeof readSync>) => {
    const result = readSync(...args);
    appendFileSync(path, concurrent);
    return result;
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => writeSessionCliFlags(path, { "session-control": true }),
      /SESSION_TAIL_CHANGED/,
    );
    assert.equal(readFileSync(path, "utf8"), initial + concurrent);
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("metadata cache detects appends even with an unchanged modification time", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-cache-"));
  try {
    const path = join(root, "session.jsonl");
    const stamp = new Date("2026-07-01T12:00:00Z");
    writeFileSync(path, `${header("append-id", "/work/example")}\n`);
    utimesSync(path, stamp, stamp);
    assert.equal(getSessionInfo(path).messageCount, undefined);
    appendFileSync(path, '{"type":"message","id":"u","message":{"role":"user"}}\n');
    utimesSync(path, stamp, stamp);
    assert.equal(getSessionInfo(path).messageCount, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions: header, nome da session_info, primo messaggio, ordine mtime", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const proj1 = join(root, "--work-proj-one--");
    const proj2 = join(root, "--work-proj-two--");
    mkdirSync(proj1, { recursive: true });
    mkdirSync(proj2, { recursive: true });

    // s1: with name (session_info) and first user message
    const s1 = join(proj2, "2026-07-01_aaa.jsonl");
    writeFileSync(
      s1,
      header("id-2", "/work/proj-two") +
        "\n" +
        JSON.stringify({ type: "session_info", id: "k1", name: "Refactor auth module" }) +
        "\n" +
        JSON.stringify({
          type: "message",
          id: "m1",
          message: { role: "user", content: "Sistemi il login, per favore" },
        }) +
        "\n",
    );
    // s2: header only (no name/message)
    const s2 = join(proj1, "2026-07-02_bbb.jsonl");
    writeFileSync(s2, header("id-3", "/work/proj-one") + "\n");
    // s3: corrupted header → present but without id
    const s3 = join(proj1, "2026-07-03_ccc.jsonl");
    writeFileSync(s3, "{non-json\n");
    writeFileSync(join(proj1, "ignorato.txt"), "no");

    const base = Date.UTC(2026, 6, 1, 12);
    utimesSync(s1, new Date(base), new Date(base));
    utimesSync(s2, new Date(base + 60_000), new Date(base + 60_000));
    utimesSync(s3, new Date(base + 120_000), new Date(base + 120_000));

    const sessions = listSessions(root);
    assert.equal(sessions.length, 3);
    // s3 (corrupted) most recent → first
    assert.equal(sessions[0]?.id, undefined);
    assert.equal(sessions[1]?.id, "id-3");
    assert.equal(sessions[2]?.id, "id-2");
    assert.equal(sessions[2]?.name, "Refactor auth module");
    assert.equal(sessions[2]?.firstMessage, "Sistemi il login, per favore");
    assert.equal(sessions[2]?.cwd, "/work/proj-two");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions: workspace filter (header.cwd and folder name)", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    // no dashes in names: - is the separator pi uses in the folder name
    const proj1 = join(root, "--work-projone--");
    const proj2 = join(root, "--work-projtwo--");
    mkdirSync(proj1, { recursive: true });
    mkdirSync(proj2, { recursive: true });

    writeFileSync(join(proj1, "a.jsonl"), header("id-1", "/work/projone") + "\n");
    const withHeader = join(proj2, "b.jsonl");
    const folderOnly = join(proj2, "c.jsonl");
    writeFileSync(withHeader, header("id-2", "/work/projtwo") + "\n");
    // without header.cwd: match via decoded folder name
    writeFileSync(folderOnly, "{type-less\n");
    const base = Date.UTC(2026, 6, 1, 12);
    utimesSync(withHeader, new Date(base + 1_000), new Date(base + 1_000));
    utimesSync(folderOnly, new Date(base), new Date(base));

    const filtered = listSessions(root, "/work/projtwo");
    assert.equal(filtered.length, 2);
    assert.ok(filtered.every((s) => s.path.startsWith(proj2)));
    assert.equal(filtered[0]?.id, "id-2");
    assert.equal(filtered[1]?.id, undefined);

    const other = listSessions(root, "/work/altro-progetto");
    assert.deepEqual(other, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("forkSession: copia la sessione nel workspace con header aggiornato", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const proj1 = join(root, "--work-projone--");
    const proj2 = join(root, "--work-projtwo--");
    mkdirSync(proj1, { recursive: true });

    const source = join(proj1, "2026-07-01_aaa.jsonl");
    writeFileSync(
      source,
      header("id-2", "/work/projone") +
        "\n" +
        JSON.stringify({ type: "session_info", id: "k1", name: "Sessione vecchia" }) +
        "\n" +
        JSON.stringify({
          type: "message",
          id: "m1",
          message: { role: "user", content: "ciao" },
        }) +
        "\n" +
        JSON.stringify({
          type: "custom",
          customType: "pi-webview-session-settings",
          id: "settings-1",
          data: {
            notifications: "desktop",
            browserToolPermissions: ["dom", "action"],
          },
        }) +
        "\n",
    );

    const { path } = forkSession(source, "/work/projtwo", root);
    assert.ok(path.startsWith(proj2), "fork nella cartella del workspace");
    assert.notEqual(path, source);

    const lines = readFileSync(path, "utf-8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const headerLine = lines[0];
    assert.equal(headerLine.type, "session");
    assert.equal(headerLine.cwd, "/work/projtwo");
    assert.equal(headerLine.parentSession, source);
    assert.ok(headerLine.id && headerLine.id !== "id-2");
    // entries copied, original header excluded
    assert.equal(lines.length, 4);
    assert.equal(lines[1].type, "session_info");
    assert.equal(lines[1].name, "Sessione vecchia");
    assert.equal(lines[2].type, "message");
    assert.deepEqual(lines[3].data, { notifications: "desktop" });
    // the original is not touched
    assert.ok(readFileSync(source, "utf-8").includes("id-2"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("moveSession: sposta la sessione nel nuovo workspace senza duplicati", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-move-"));
  try {
    const proj1 = join(root, "--work-projone--");
    const proj2 = join(root, "--work-projtwo--");
    mkdirSync(proj1, { recursive: true });

    const source = join(proj1, "2026-07-01_bbb.jsonl");
    writeFileSync(
      source,
      JSON.stringify({
        type: "session",
        version: "3",
        id: "id-3",
        cwd: "/work/projone",
        parentSession: "/sessions/--work-root--/root.jsonl",
      }) +
        "\n" +
        JSON.stringify({ type: "session_info", id: "k1", name: "Da spostare" }) +
        "\n" +
        JSON.stringify({
          type: "message",
          id: "m1",
          message: { role: "user", content: "ciao" },
        }) +
        "\n" +
        JSON.stringify({
          type: "custom",
          customType: "pi-webview-session-settings",
          id: "settings-1",
          data: { notifications: "desktop", browserToolPermissions: ["dom"] },
        }) +
        "\n",
    );

    const { path } = moveSession(source, "/work/projtwo", root);
    assert.ok(
      path.startsWith(proj2),
      "sessione spostata nella cartella del nuovo workspace",
    );
    assert.equal(existsSync(source), false, "l'originale viene rimosso");

    const lines = readFileSync(path, "utf-8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(lines[0].cwd, "/work/projtwo");
    assert.ok(lines[0].id && lines[0].id !== "id-3");
    // the chain stays on the original parent: pointing at the removed file would dangle
    assert.equal(lines[0].parentSession, "/sessions/--work-root--/root.jsonl");
    assert.equal(lines.length, 4);
    assert.equal(lines[1].name, "Da spostare");
    assert.equal(lines[2].type, "message");
    assert.deepEqual(lines[3].data, { notifications: "desktop" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("move and fork stream records across chunks without reading the whole JSONL", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-copy-"));
  const path = join(root, "large.jsonl");
  const first = header("large", "/old") + "\r\n";
  const start = '{"type":"message","id":"m","message":{"role":"user","content":"';
  const padding = "x".repeat(256 * 1024 - Buffer.byteLength(first + start) - 1);
  const message = `${start}${padding}🎮\u2028text"}}`;
  // Re-serializing unknown entries would lose significant digits.
  const unknown = '{"type":"custom", "data":9007199254740993}';
  const settings = (id: string) =>
    JSON.stringify({
      type: "custom",
      id,
      customType: "pi-webview-session-settings",
      data: { notifications: "off", browserToolPermissions: ["script"] },
    });
  const records = [settings("a"), message, unknown, settings("b")];
  writeFileSync(path, first + records.join("\r\n"));
  const wholeFile = t.mock.method(fs, "readFileSync");
  syncBuiltinESMExports();
  try {
    const fork = forkSession(path, "/fork", root);
    const move = moveSession(path, "/move", root);
    assert.equal(wholeFile.mock.calls.filter((c) => c.arguments[0] === path).length, 0);
    assert.equal(existsSync(path), false);
    for (const copy of [fork, move]) {
      const lines = readFileSync(copy.path, "utf8").trimEnd().split("\n");
      assert.equal(lines.length, 5);
      assert.equal(lines[2], message);
      assert.equal(lines[3], unknown);
      assert.deepEqual(JSON.parse(lines[1]!).data, { notifications: "off" });
      assert.deepEqual(JSON.parse(lines[4]!).data, { notifications: "off" });
      assert.equal(JSON.parse(lines[0]!).parentSession, copy === fork ? path : undefined);
    }
  } finally {
    wholeFile.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("move rolls back a failed flush or a concurrent append without losing the source", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-rollback-"));
  const path = join(root, "source.jsonl");
  const target = join(root, encodeProjectFolder("/new"));
  const original = `${header("original", "/old")}\n{"type":"message","id":"m"}\n`;
  const extra = '{"type":"session_info","name":"Late write"}\n';
  writeFileSync(path, original);
  const flush = t.mock.method(fs, "fsyncSync", () => {
    throw new Error("disk full");
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => moveSession(path, "/new", root), /disk full/);
    assert.equal(readFileSync(path, "utf8"), original);
    assert.deepEqual(readdirSync(target), []);
    flush.mock.mockImplementation(() => appendFileSync(path, extra));
    assert.throws(() => moveSession(path, "/new", root), /changed during the move/);
    assert.equal(readFileSync(path, "utf8"), original + extra);
    assert.deepEqual(readdirSync(target), []);
  } finally {
    flush.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser grants live and disappear with their session file", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-session-settings-"));
  try {
    const path = join(root, "session.jsonl");
    writeFileSync(path, `${header("id-settings", "/work/project")}\n`);
    writeSessionSettings(path, {
      notifications: "desktop",
      browserToolPermissions: ["dom", "action"],
    });
    assert.deepEqual(readSessionSettings(path), {
      notifications: "desktop",
      browserToolPermissions: ["dom", "action"],
    });
    deleteSessionFile(path);
    assert.equal(existsSync(path), false);
    assert.deepEqual(readSessionSettings(path), {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions: tutte le sessioni ordinate dalla più recente (all)", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const projA = join(root, "--work-projone--");
    const projB = join(root, "--work-projtwo--");
    mkdirSync(projA, { recursive: true });
    mkdirSync(projB, { recursive: true });

    const old1 = join(projA, "2026-07-01_a.jsonl");
    const mid = join(projB, "2026-07-02_b.jsonl");
    const new1 = join(projA, "2026-07-03_c.jsonl");
    writeFileSync(old1, header("id-old", "/work/projone") + "\n");
    writeFileSync(mid, header("id-mid", "/work/projtwo") + "\n");
    writeFileSync(new1, header("id-new", "/work/projone") + "\n");
    const base = Date.UTC(2026, 6, 1, 12);
    utimesSync(old1, new Date(base), new Date(base));
    utimesSync(mid, new Date(base + 60_000), new Date(base + 60_000));
    utimesSync(new1, new Date(base + 120_000), new Date(base + 120_000));

    const all = listSessions(root); // senza filtro: tutte
    assert.deepEqual(
      all.map((s) => s.id),
      ["id-new", "id-mid", "id-old"],
    );

    const filtered = listSessions(root, "/work/projone");
    assert.deepEqual(
      filtered.map((s) => s.id),
      ["id-new", "id-old"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readSessionInfo: conteggio su TUTTO il file e ultima attività dai timestamp", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const proj = join(root, "--work-projone--");
    mkdirSync(proj, { recursive: true });
    const path = join(proj, "2026-07-01_a.jsonl");
    // beyond the old 512KB limit: the count must include everything
    const lines = [header("id-1", "/work/projone")];
    for (let i = 0; i < 30; i++) {
      lines.push(
        JSON.stringify({
          type: "message",
          id: `m${i}`,
          timestamp: new Date(Date.UTC(2026, 6, 1, 12) + i * 60_000).toISOString(),
          message: { role: "user", content: `messaggio ${i}` },
        }),
      );
    }
    lines.push(
      JSON.stringify({
        type: "compaction",
        id: "c1",
        timestamp: "2026-07-01T13:00:00.000Z",
        summary: "first",
      }),
      JSON.stringify({
        type: "compaction",
        id: "c2",
        timestamp: "2026-07-01T13:10:00.000Z",
        summary: "second",
      }),
      JSON.stringify({
        type: "session_info",
        id: "i1",
        timestamp: "2026-07-01T13:15:00.000Z",
        name: "renamed",
      }),
    );
    // 40KB of padding at the end to exceed the old limit
    const big = "x".repeat(600 * 1024);
    writeFileSync(path, lines.join("\n") + "\n" + big + "\n");

    const s = listSessions(root)[0];
    assert.ok(s);
    assert.equal(s.messageCount, 30, "conteggio su tutto il file");
    assert.equal(s.firstMessage, "messaggio 0");
    // last activity = timestamp of the last message, not the file mtime
    assert.equal(s.lastActivity, Date.parse("2026-07-01T12:29:00.000Z"));
    assert.equal(s.lastEventAt, Date.parse("2026-07-01T13:15:00.000Z"));
    assert.equal(s.compactionCount, 2);
    // on-disk size of the jsonl file (used by the resume recap)
    assert.equal(s.sizeBytes, statSync(path).size);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("getSessionInfo: info aggiornata di una singola sessione", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const proj = join(root, "--work-projone--");
    mkdirSync(proj, { recursive: true });
    const path = join(proj, "2026-07-01_a.jsonl");
    writeFileSync(
      path,
      header("id-1", "/work/projone") +
        "\n" +
        JSON.stringify({ type: "session_info", id: "k1", name: "Nuovo nome" }) +
        "\n" +
        JSON.stringify({
          type: "message",
          id: "m1",
          message: { role: "user", content: "primo messaggio" },
        }) +
        "\n",
    );
    const info = getSessionInfo(path);
    assert.equal(info.path, path);
    assert.equal(info.name, "Nuovo nome");
    assert.equal(info.firstMessage, "primo messaggio");
    assert.equal(info.messageCount, 1);
    assert.ok(typeof info.mtime === "number");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renameSessionFile preserves the active branch parent", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const path = join(root, "rename.jsonl");
    writeFileSync(
      path,
      header("session-1", "/work/project") +
        "\n" +
        JSON.stringify({ type: "message", id: "leaf", message: { role: "user" } }) +
        "\n",
    );
    renameSessionFile(path, "New name");
    const entry = JSON.parse(readFileSync(path, "utf8").trimEnd().split("\n").at(-1)!);
    assert.equal(entry.type, "session_info");
    assert.equal(entry.parentId, "leaf");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("session model follows the active branch and becomes explicit resume args", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-webview-sessions-"));
  try {
    const path = join(root, "branch.jsonl");
    writeFileSync(
      path,
      [
        header("session-1", "/work/project"),
        JSON.stringify({
          type: "message",
          id: "base",
          message: { role: "assistant", provider: "deepseek", model: "deepseek-v4" },
        }),
        JSON.stringify({
          type: "model_change",
          id: "detached",
          parentId: "base",
          provider: "openai",
          modelId: "detached-model",
        }),
        JSON.stringify({
          type: "message",
          id: "active",
          parentId: "base",
          message: { role: "assistant", provider: "anthropic", model: "active-model" },
        }),
        JSON.stringify({
          type: "custom",
          id: "leaf",
          parentId: "active",
          customType: "test",
          data: {},
        }),
      ].join("\n") + "\n",
    );

    assert.deepEqual(readSessionModel(path), {
      provider: "anthropic",
      id: "active-model",
    });
    assert.deepEqual(sessionModelArgs(path), [
      "--provider",
      "anthropic",
      "--model",
      "active-model",
    ]);
    assert.deepEqual(getSessionInfo(path).model, {
      provider: "anthropic",
      id: "active-model",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions: cartella mancante → lista vuota", () => {
  assert.deepEqual(listSessions(join(tmpdir(), "pi-webview-inesistente-xyz")), []);
});

test("defaultSessionDir: percorso canonico di pi", () => {
  assert.ok(defaultSessionDir().endsWith(join(".pi", "agent", "sessions")));
});

// --- project folder encoding (parity with the C# SessionStore, concept 0005) ---

test("encodeProjectFolder: windows separators and ':' become -", () => {
  assert.equal(encodeProjectFolder("C:\\proj\\sub"), "--C--proj-sub--");
  assert.equal(encodeProjectFolder("/home/user"), "--home-user--");
});

test("listSessions: workspace filter with a windows path", () => {
  const dir = mkdtempSync(join(tmpdir(), "piw-sess-win-"));
  try {
    const projDir = join(dir, encodeProjectFolder("C:\\proj"));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(
      join(projDir, "sess.jsonl"),
      header("id1", "C:\\proj") +
        "\n" +
        JSON.stringify({ type: "message", role: "user", content: "ciao" }) +
        "\n",
    );
    const sessions = listSessions(dir, "C:\\proj");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.cwd, "C:\\proj");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSessions: Windows project paths with # and dots remain local", () => {
  const dir = mkdtempSync(join(tmpdir(), "piw-sess-win-special-"));
  try {
    const cwd = "C:\\work\\c#\\demo.1.2\\source\\app";
    const projDir = join(dir, encodeProjectFolder(cwd));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(join(projDir, "sess.jsonl"), header("id-special", cwd) + "\n");

    assert.equal(
      listSessions(dir, "c:/WORK/c#/demo.1.2/source/app")[0]?.id,
      "id-special",
    );
    assert.equal(listSessions(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSessions: windows workspace matching ignores case and separator style", () => {
  const dir = mkdtempSync(join(tmpdir(), "piw-sess-win-case-"));
  try {
    const projDir = join(dir, encodeProjectFolder("c:\\work\\pi-webview"));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(
      join(projDir, "sess.jsonl"),
      header("id-win", "c:\\work\\pi-webview") + "\n",
    );

    const sessions = listSessions(dir, "C:/Work/pi-webview");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.id, "id-win");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSessions: falls back to the header cwd when the encoded folder differs", () => {
  const dir = mkdtempSync(join(tmpdir(), "piw-sess-win-fallback-"));
  try {
    const legacyDir = join(dir, "--legacy-project-folder--");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, "sess.jsonl"),
      header("id-fallback", "C:\\Work\\pi-webview") + "\n",
    );

    const sessions = listSessions(dir, "C:\\Work\\pi-webview");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.id, "id-fallback");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
