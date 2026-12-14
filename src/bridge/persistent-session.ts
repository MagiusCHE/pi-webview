import type { RpcEvent } from "../ide/protocol.ts";

export const REMOTE_IDLE_MS = 60 * 60_000;

/** A lease on one pi process, independent of both the socket and bridge idle
 * timeout. Completed conversation history always comes from pi, not a log of
 * WebSocket frames. Keep only the presentation state missing from get_messages. */
export class PersistentSession {
  private connected = true;
  private expiry?: ReturnType<typeof setTimeout>;
  private readonly expire: () => void;
  private agent = false;
  private compacting = false;
  private stream: RpcEvent[] = [];
  private readonly tools = new Map<string, RpcEvent>();
  private queue?: RpcEvent;
  private question?: RpcEvent;
  private questionDeadline = 0;

  constructor(expire: () => void) {
    this.expire = expire;
  }

  attach(): void {
    this.connected = true;
    clearTimeout(this.expiry);
    this.expiry = undefined;
  }

  detach(): void {
    if (!this.connected) return;
    this.connected = false;
    this.updateExpiry();
  }

  private updateExpiry(): void {
    clearTimeout(this.expiry);
    this.expiry = undefined;
    if (!this.connected && !this.agent && !this.compacting) {
      this.expiry = setTimeout(this.expire, REMOTE_IDLE_MS);
    }
  }

  reset(): void {
    this.agent = this.compacting = false;
    this.tools.clear();
    this.stream = [];
    this.question = this.queue = undefined;
    this.updateExpiry();
  }

  dispose(): void {
    clearTimeout(this.expiry);
  }

  answered(id: unknown): void {
    if (this.question?.id === id) this.question = undefined;
  }

  record(event: RpcEvent): void {
    switch (event.type) {
      case "agent_start":
      case "turn_start":
        this.agent = true;
        this.updateExpiry();
        break;
      case "agent_settled":
        // agent_end can still be followed by retries, compaction or steering.
        this.agent = false;
        this.stream = [];
        this.tools.clear();
        this.question = undefined;
        this.updateExpiry();
        break;
      case "compaction_start":
      case "compaction_end":
        this.compacting = event.type === "compaction_start";
        this.updateExpiry();
        break;
      case "message_start":
        if ((event.message as { role?: string })?.role === "assistant") {
          this.stream = [event];
        }
        if (!this.agent) this.updateExpiry();
        break;
      case "message_update":
        if (this.stream.length) appendDelta(this.stream, event);
        break;
      case "message_end":
        if ((event.message as { role?: string })?.role === "assistant") this.stream = [];
        break;
      case "tool_execution_start":
        if (typeof event.toolCallId === "string") {
          this.tools.set(event.toolCallId, {
            type: event.type,
            toolCallId: event.toolCallId,
          });
        }
        break;
      case "tool_execution_end":
        if (typeof event.toolCallId === "string") this.tools.delete(event.toolCallId);
        break;
      case "queue_update":
        // The latest presentation snapshot from pi, never commands to resend.
        this.queue = event;
        break;
      case "extension_ui_request":
        if (["confirm", "input", "select", "editor"].includes(String(event.method))) {
          this.question = event;
          this.questionDeadline =
            typeof event.timeout === "number" && event.timeout > 0
              ? Date.now() + event.timeout
              : Infinity;
        }
        break;
    }
  }

  /** Taken synchronously at the exact get_messages response boundary. */
  snapshot(): RpcEvent[] {
    const events: RpcEvent[] = [];
    if (this.agent) events.push({ type: "agent_start" });
    if (this.compacting) events.push({ type: "compaction_start" });
    if (this.queue) events.push(this.queue);
    for (const tool of this.tools.values()) events.push(tool);
    for (const event of this.stream) events.push(event);
    if (this.question && Date.now() < this.questionDeadline) events.push(this.question);
    return events;
  }
}

// RPC streams deltas only. Merge consecutive chunks of a block so even a long
// generation needs one copy of the current content, not a frame per token.
function appendDelta(stream: RpcEvent[], event: RpcEvent): void {
  const delta = event.assistantMessageEvent as RpcEvent | undefined;
  if (
    !delta ||
    delta.type === "text_end" ||
    delta.type === "text_start" ||
    delta.type === "thinking_start"
  )
    return;
  const previous = stream.at(-1)?.assistantMessageEvent as RpcEvent | undefined;
  if (
    previous?.type === delta.type &&
    previous.contentIndex === delta.contentIndex &&
    typeof previous.delta === "string" &&
    typeof delta.delta === "string"
  ) {
    previous.delta += delta.delta;
    return;
  }
  stream.push({ type: "message_update", assistantMessageEvent: { ...delta } });
}
