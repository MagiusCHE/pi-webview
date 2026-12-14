import assert from "node:assert/strict";
import test from "node:test";
import { isRemoteConnection } from "../src/bridge/bind.ts";
import { PersistentSession, REMOTE_IDLE_MS } from "../src/bridge/persistent-session.ts";

test("remote sessions follow the requested endpoint, not the bridge bind address", () => {
  for (const host of ["localhost:7361", "LOCALHOST.", "127.0.0.1:7361", "[::1]:7361"]) {
    assert.equal(isRemoteConnection(host, "127.0.0.1", undefined), false);
  }
  for (const host of ["100.64.5.6:7361", "host.tailnet.example", "192.168.1.1"]) {
    assert.equal(isRemoteConnection(host, "127.0.0.1", undefined), true);
  }
  assert.equal(isRemoteConnection("localhost", "127.0.0.1", "192.0.2.3"), true);
  assert.equal(isRemoteConnection("localhost", "192.0.2.3", "127.0.0.1"), true);
});

test("expiry requires a full hour both disconnected and idle", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let expired = 0;
  const session = new PersistentSession(() => expired++);
  assert.equal(REMOTE_IDLE_MS, 3_600_000);
  t.mock.timers.tick(2 * REMOTE_IDLE_MS);
  session.detach();
  t.mock.timers.tick(REMOTE_IDLE_MS - 1);
  session.attach();
  t.mock.timers.tick(2 * REMOTE_IDLE_MS);
  session.detach();
  t.mock.timers.tick(REMOTE_IDLE_MS - 1);
  // Another agent can wake an idle orchestrator while the phone is away.
  session.record({ type: "agent_start" });
  session.record({ type: "agent_end" });
  session.record({ type: "compaction_start" });
  session.record({ type: "compaction_end" });
  t.mock.timers.tick(2 * REMOTE_IDLE_MS);
  assert.equal(expired, 0);
  session.record({ type: "agent_settled" });
  t.mock.timers.tick(REMOTE_IDLE_MS - 1);
  assert.equal(expired, 0);
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
});

test("manual compaction, process replacement and disposal manage the lease", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new PersistentSession(() => assert.fail("premature expiry"));
  session.record({ type: "compaction_start" });
  session.detach();
  t.mock.timers.tick(REMOTE_IDLE_MS * 2);
  assert.deepEqual(session.snapshot(), [{ type: "compaction_start" }]);
  session.reset();
  assert.deepEqual(session.snapshot(), []);
  t.mock.timers.tick(REMOTE_IDLE_MS - 1);
  session.dispose();
  t.mock.timers.tick(REMOTE_IDLE_MS);
});

test("only unfinished output, current queues and unanswered questions accompany history", () => {
  const session = new PersistentSession(() => assert.fail());
  const start = { type: "agent_start" };
  const assistant = { role: "assistant" };
  const message = { type: "message_start", message: assistant };
  const delta = (text: string) => ({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
  });
  const queue = { type: "queue_update", steering: ["same", "same"], followUp: [] };
  const tool = { type: "tool_execution_start", toolCallId: "tool-1" };
  const question = { type: "extension_ui_request", id: "q", method: "select" };
  for (const event of [start, message, delta("a"), delta("b"), queue])
    session.record(event);
  assert.deepEqual(session.snapshot(), [start, queue, message, delta("ab")]);
  session.record({ type: "message_end", message: assistant });
  session.record(tool);
  session.record(question);
  session.record({ type: "extension_ui_request", method: "notify", id: "n" });
  session.answered("other");
  assert.deepEqual(session.snapshot(), [start, queue, tool, question]);
  session.answered("q");
  session.record({ type: "tool_execution_end", toolCallId: "tool-1" });
  session.record({ type: "agent_settled", aborted: true });
  assert.deepEqual(session.snapshot(), [queue]);
  session.reset();
  assert.deepEqual(session.snapshot(), []);
});
