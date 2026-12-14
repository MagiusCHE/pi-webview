import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import type { RpcEvent } from "../src/ide/protocol.ts";

test(
  "remote socket loss retains pi, offline messages and the live stream beyond bridge idle",
  { timeout: 15_000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "piw-remote-"));
    const windows = process.platform === "win32";
    copyFileSync("tests/fixtures/persistent-pi.mjs", join(home, "fixture.mjs"));
    writeFileSync(
      join(home, windows ? "pi.cmd" : "pi"),
      windows
        ? '@node "%~dp0fixture.mjs" %*\r\n'
        : '#!/usr/bin/env node\nimport("./fixture.mjs");\n',
      { mode: 0o755 },
    );
    const bridge = spawn(
      process.execPath,
      [resolve("src/bridge/index.ts"), "--idle-timeout", "1"],
      {
        cwd: home,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: home,
          APPDATA: home,
          PATH: home + delimiter + process.env.PATH,
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const sockets: WebSocket[] = [];
    t.after(async () => {
      for (const ws of sockets) ws.terminate();
      if (bridge.exitCode === null && bridge.signalCode === null) {
        const closed = once(bridge, "close");
        bridge.kill();
        await closed;
      }
      rmSync(home, { recursive: true, force: true });
    });
    let output = "";
    for await (const chunk of bridge.stdout.iterator({ destroyOnReturn: false })) {
      output += chunk;
      if (output.includes("\n")) break;
    }
    const endpoint = output.match(/BRIDGE_READY (\S+)/)?.[1];
    assert.ok(endpoint);
    async function connect(remote: boolean, sessionId?: string) {
      const url = new URL(endpoint!);
      if (sessionId) url.searchParams.set("sessionId", sessionId);
      else url.searchParams.set("new", "1");
      const ws = new WebSocket(url, { headers: remote ? { Host: "phone.example" } : {} });
      sockets.push(ws);
      const events: RpcEvent[] = [];
      ws.on("message", (bytes) => events.push(JSON.parse(bytes.toString()).payload));
      await once(ws, "open");
      const rpc = async (type: string) => {
        const id = `${type}-${events.length}`;
        ws.send(JSON.stringify({ channel: "rpc", payload: { type, id } }));
        for (;;) {
          const response = events.find((e) => e.type === "response" && e.id === id);
          if (response) return response;
          await once(ws, "message");
        }
      };
      const state = (await rpc("get_state")).data as {
        sessionId: string;
        pid: number;
        isStreaming: boolean;
      };
      return { ws, rpc, events, state };
    }
    const local = await connect(false);
    assert.equal(
      local.events.some((e) => e.type === "persistent_session"),
      false,
    );
    const first = await connect(true);
    assert.equal(first.events[0]?.resumed, false);
    assert.notEqual(first.state.pid, local.state.pid);
    local.ws.close();
    await first.rpc("prompt");
    first.ws.terminate();
    await once(first.ws, "close");
    await delay(1_300);
    assert.equal(bridge.exitCode, null, "detached session prevents bridge idle shutdown");
    const second = await connect(true, first.state.sessionId);
    assert.equal(second.events[0]?.resumed, true);
    assert.equal(second.state.pid, first.state.pid);
    assert.equal(second.state.isStreaming, true);
    const history = await second.rpc("get_messages");
    assert.match(JSON.stringify(history.data), /completed offline/);
    assert.match(JSON.stringify(history.live), /still working/);
    const replaced = once(second.ws, "close");
    const third = await connect(true, first.state.sessionId);
    assert.equal((await replaced)[0], 4001);
    assert.equal(third.state.pid, first.state.pid);
    await third.rpc("finish");
    assert.ok(third.events.some((e) => e.type === "agent_settled"));
    third.ws.close();
    await once(third.ws, "close");
    const settled = await connect(true, first.state.sessionId);
    assert.equal(settled.state.pid, first.state.pid);
    const finalHistory = await settled.rpc("get_messages");
    assert.deepEqual(finalHistory.live, []);
    assert.match(JSON.stringify(finalHistory.data), /still working\.\.\. done/);
  },
);
