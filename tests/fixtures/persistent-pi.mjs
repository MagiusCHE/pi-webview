// Deterministic RPC child for socket lifecycle tests. No model or real sessions.
import { randomUUID } from "node:crypto";

const sessionId = randomUUID();
const messages = [];
let active = false;
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const delta = (text) =>
  emit({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      delta: text,
    },
  });
const message = (role, text) => ({
  role,
  content: [{ type: "text", text }],
  timestamp: Date.now(),
});
function respond({ type, id }) {
  let data = {};
  if (type === "get_state") {
    data = {
      sessionId,
      isStreaming: active,
      pid: process.pid,
      model: { id: "fake", provider: "fake" },
    };
  } else if (type === "get_messages") data = { messages };
  else if (type === "get_entries") data = { entries: [] };
  else if (type === "prompt") {
    active = true;
    emit({ type: "agent_start" });
    const user = message("user", "work");
    messages.push(user);
    emit({ type: "message_start", message: user });
    setTimeout(() => {
      const completed = message("assistant", "completed offline");
      messages.push(completed);
      emit({ type: "message_start", message: completed });
      delta("completed offline");
      emit({ type: "message_end", message: completed });
      emit({ type: "turn_start" });
      emit({ type: "message_start", message: message("assistant", "") });
      delta("still ");
      delta("working");
    }, 250);
  } else if (type === "finish") {
    active = false;
    const completed = message("assistant", "still working... done");
    messages.push(completed);
    delta("... done");
    emit({ type: "message_end", message: completed });
    emit({ type: "agent_settled" });
  }
  emit({ type: "response", command: type, id, success: true, data });
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  const lines = (buffer + chunk).split("\n");
  buffer = lines.pop();
  for (const line of lines) respond(JSON.parse(line));
});
