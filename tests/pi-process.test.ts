import assert from "node:assert/strict";
import childProcess, { type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve, join } from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { PiProcess } from "../src/bridge/pi-process.ts";
import { compactHistoryResponse, withAgentStopEntries } from "../src/ide/agent-stop.ts";
import type { RpcEvent } from "../src/ide/protocol.ts";

function harness(context: TestContext, args: string[] = []) {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  mkdirSync(".tmp", { recursive: true });
  const root = mkdtempSync(resolve(".tmp", "pi-startup-"));
  const shim = join(root, "pi.cmd");
  const script = join(root, "fixture.js");
  writeFileSync(shim, 'node "%~dp0fixture.js" %*');
  writeFileSync(script, "");
  const children: Array<ReturnType<typeof createChild>> = [];
  const invocations: Array<{ command: string; args: string[] }> = [];
  function createChild() {
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: context.mock.fn(),
    });
  }
  const spawn = context.mock.method(childProcess, "spawn", (...input: unknown[]) => {
    invocations.push({ command: input[0] as string, args: input[1] as string[] });
    const child = createChild();
    children.push(child);
    return child as unknown as ChildProcess;
  });
  syncBuiltinESMExports();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const events: Record<string, unknown>[] = [];
  const exits: unknown[][] = [];
  const pi = new PiProcess(
    shim,
    {
      onEvent: (event) => events.push(event),
      onExit: (...exit) => exits.push(exit),
    },
    { args },
  );
  context.after(() => {
    pi.dispose();
    spawn.mock.restore();
    syncBuiltinESMExports();
    context.mock.timers.reset();
    Object.defineProperty(process, "platform", platform);
    rmSync(root, { recursive: true, force: true });
  });
  return { pi, children, invocations, script, events, exits, root };
}

// The launcher resolves a Windows `pi.cmd` shim to Node plus the real CLI entry.
// That branch reads the platform at module load, so the test is meaningful only
// on Windows: elsewhere the POSIX spawn path is exercised by the other tests.
const windowsOnly =
  process.platform === "win32" ? false : "Windows-only launcher resolution";

for (const mode of ["new", "reload"] as const) {
  test(
    `Windows ${mode} session stays alive through slow startup and accepts RPC`,
    { skip: windowsOnly },
    (context) => {
      const args = mode === "reload" ? ["--session", "saved-session.jsonl"] : [];
      const h = harness(context, args);
      h.pi.start();
      const child = h.children[0]!;
      h.pi.send({ id: mode, type: "get_state" });
      assert.deepEqual(h.invocations[0], {
        command: process.execPath,
        args: [h.script, "--mode", "rpc", ...args],
      });
      context.mock.timers.tick(120_000);
      assert.equal(h.pi.running, true);
      assert.equal(child.kill.mock.callCount(), 0);
      assert.equal(h.invocations.length, 1);
      assert.match(child.stdin.read().toString(), /get_state/);
      child.stdout.emit(
        "data",
        Buffer.from(JSON.stringify({ type: "response", id: mode, success: true }) + "\n"),
      );
      assert.equal(h.events.length, 1);
      assert.equal(h.events[0]?.id, mode);
      h.pi.send({ type: "get_messages" });
      assert.match(child.stdin.read().toString(), /get_messages/);
    },
  );
}

test("large chunked histories preserve RPC IDs and subsequent responses", (context) => {
  const h = harness(context);
  h.pi.start();
  const response = {
    type: "response",
    command: "get_entries",
    id: "history-request",
    success: true,
    data: {
      leafId: "tool",
      entries: [
        {
          id: "tool",
          parentId: null,
          type: "message",
          timestamp: "2026-11-15T10:00:00Z",
          message: {
            role: "toolResult",
            timestamp: 1,
            toolCallId: "call",
            content: [
              { type: "text", text: "Large response 漢字 🎮\u2028".repeat(250_000) },
            ],
          },
        },
      ],
    },
  };
  const following = { type: "response", command: "get_state", id: "next", success: true };
  const bytes = Buffer.from(
    JSON.stringify(response) + "\n" + JSON.stringify(following) + "\n",
  );
  for (let offset = 0; offset < bytes.length; offset += 65_536) {
    h.children[0]!.stdout.emit("data", bytes.subarray(offset, offset + 65_536));
  }
  assert.equal(h.events.length, 2);
  assert.deepEqual(h.events[1], following);
  const history = h.events[0] as RpcEvent;
  assert.equal(history.id, response.id);
  assert.deepEqual(history.data, response.data);
  const compact = compactHistoryResponse(history);
  assert.ok(JSON.stringify(compact).length < 500);
  assert.equal(compact.id, response.id);
});

test("oversized histories combine a compact disk prefix with Pi's live branch and tail", (t) => {
  const h = harness(t);
  h.pi.start();
  const child = h.children[0]!;
  const path = join(h.root, "large.jsonl");
  const user = { role: "user", timestamp: 1000, content: "not needed in metadata" };
  const stop = {
    type: "custom",
    customType: "pi-webview-agent-stop",
    data: { version: 1 },
    id: "stop",
    parentId: "u",
    timestamp: new Date(2000).toISOString(),
  };
  const entries = [
    { type: "message", id: "u", parentId: null, message: user },
    stop,
    { type: "message", id: "other", parentId: "u", message: { ...user, timestamp: 3 } },
  ];
  writeFileSync(
    path,
    [
      { type: "session", id: "s" },
      ...entries,
      { type: "session_info", id: "host-only", parentId: "other", name: "Renamed" },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );
  // Exercise the large-file path without writing hundreds of MB per test run.
  const stat = fs.statSync(path);
  stat.size = 1024 ** 3;
  const statMock = t.mock.method(fs, "statSync", () => stat);
  syncBuiltinESMExports();
  const respond = (command: string, id: string, data: unknown) => {
    const event = { type: "response", command, id, success: true, data };
    child.stdout.write(JSON.stringify(event) + "\n");
  };
  const send = (payload: Record<string, unknown>) => {
    h.pi.send(payload);
    return JSON.parse(child.stdin.read().toString());
  };
  try {
    const full = { type: "get_entries", id: "full" };
    respond("get_state", "state", { sessionFile: path, sessionId: "s" });
    assert.deepEqual(send(full), { ...full, since: "other" });
    const partial = { type: "get_entries", id: "partial", since: "u" };
    assert.deepEqual(send(partial), partial);
    respond("get_entries", "partial", { leafId: "stop", entries: [stop] });
    assert.deepEqual(h.events.at(-1)?.data, { leafId: "stop", entries: [stop] });

    const live = { type: "custom", id: "live", parentId: "stop" };
    respond("get_entries", "full", { leafId: "live", entries: [live] });
    const result = h.events.at(-1) as RpcEvent;
    assert.doesNotMatch(JSON.stringify(result), /not needed|host-only/);
    const expected = { leafId: "live", entries: [...entries, live] };
    assert.deepEqual(
      compactHistoryResponse(result),
      compactHistoryResponse({ ...result, data: expected }),
    );
    assert.deepEqual(withAgentStopEntries([user], result.data), [
      user,
      { role: "agentStop", timestamp: 2000 },
    ]);
    respond("get_state", "switch", { sessionFile: path, sessionId: "different" });
    assert.deepEqual(send(full), full);
  } finally {
    statMock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("disposing during reload cancels a pending crash restart", (context) => {
  const h = harness(context);
  h.pi.start();
  h.children[0]!.emit("exit", 1, null);
  h.pi.dispose();
  context.mock.timers.tick(120_000);
  assert.equal(h.invocations.length, 1);
  assert.equal(h.pi.running, false);
});

test("slow failed boots still exhaust the crash retry budget", (context) => {
  const h = harness(context);
  h.pi.start();
  for (let attempt = 0; attempt < 6; attempt++) {
    context.mock.timers.tick(60_000);
    h.children[attempt]!.emit("exit", 1, null);
    context.mock.timers.tick(1_000);
  }
  assert.equal(h.invocations.length, 6);
  assert.equal(h.exits.length, 1);
  assert.equal(h.pi.running, false);
});
