// Michael and Associates fork: one chat turn, MetaBrain's own agent loop. Each step sends the conversation to the
// firm's LLM Router (route "analytics"), which answers or asks for Metabase tools; the tools run as the signed-in
// person, their results go back, and so on until the model answers, hands the request off to Claude.ai, or uses up
// its steps. What happens streams back as the parts Metabase's chat stream takes
// (`metabase.metabot.self.core/parts->aisdk-sse-xf` lists them).
import {
  loadConversation,
  saveConversation,
  type StoredConversation,
} from "./conversations.ts";
import {
  codeEditPart,
  editorBuffer,
  type EditorBuffer,
  WRITE_SQL_TOOL,
  WRITE_SQL_TOOL_NAME,
} from "./editor.ts";
import { HAND_OFF_TOOL, HAND_OFF_TOOL_NAME, handOffText } from "./handoff.ts";
import { MetabaseTools, type ToolResult } from "./metabase.ts";
import {
  instructions,
  type Situation,
  sqlBoxOutOfSteps,
  turnMessage,
  WRAP_UP,
} from "./prompt.ts";
import {
  callRouter,
  type FunctionCall,
  type FunctionTool,
  type Item,
  type RouterReply,
} from "./router.ts";
import { toolTitle } from "./tools.ts";

export interface HistoryEntry {
  role: "user" | "assistant";
  text: string;
}

export interface TurnRequest {
  conversationId: string;
  // Where the person asked: "internal" (the chat panel), "nlq" (the full-page Ask chat) or "sql" (the SQL editor's
  // prompt box). Metabase builds from before "sql" existed sent no profile.
  profile?: string;
  message: string;
  // Metabase's chat context: what the person is looking at, their local time, what they may do.
  context: unknown;
  // The conversation before this message, as Metabase saved it (text only).
  history: HistoryEntry[];
  user: { id: number; name: string };
  // Metabase's MCP endpoint and an access token for the signed-in person, good for this turn only.
  mcp: { url: string; token: string };
}

export type Part =
  | { type: "start" }
  | { type: "text"; id: string; text: string }
  | { type: "tool-input-start"; id: string; function: string }
  | {
      type: "tool-input";
      id: string;
      function: string;
      arguments: unknown;
      title: string;
    }
  | { type: "tool-output"; id: string; result: { output: string } }
  | { type: "tool-output"; id: string; error: { message: string } }
  | ReturnType<typeof codeEditPart>
  | {
      type: "usage";
      model: string;
      usage: {
        promptTokens: number;
        completionTokens: number;
        cacheCreationTokens: number;
        cacheReadTokens: number;
      };
    };

const ROUTE = "analytics";
const APP = "metabrain";
// Rounds of tool calls one message gets. A request that needs more belongs in Claude.ai.
export const MAX_STEPS = 10;
// The panel shows the start of a tool's result; the model gets it whole.
const MAX_PANEL_OUTPUT_CHARS = 2000;
// A custom graph card's display and the setting that holds its code (`metabase.ma-graph.core`). MetaBrain never builds
// or edits one: they are built in Claude.ai.
const CUSTOM_GRAPH_DISPLAY = "ma_graph";
const CUSTOM_GRAPH_CODE_SETTING = "ma_graph.html";
// The output of a call whose result never came back because the person stopped the reply.
const STOPPED_OUTPUT =
  "The reply was stopped before this call's result came back; it may have run.";

export async function* runTurn(
  request: TurnRequest,
  abort: AbortController,
): AsyncGenerator<Part> {
  const turn = new Turn(request, abort.signal);
  try {
    yield* turn.run();
  } finally {
    turn.save();
  }
}

class Turn {
  private readonly request: TurnRequest;
  private readonly signal: AbortSignal;
  private readonly started = Date.now();
  // The conversation before this message: what this service stored, or Metabase's own history when it has none.
  private readonly earlier: Item[];
  // How many of the person's messages the conversation has, this one included.
  private readonly turns: number;
  // What this message adds, as sent: the person's message (without the context), then every step's items.
  private readonly items: Item[];
  private readonly usage = {
    model: "",
    prompt: 0,
    completion: 0,
    cached: 0,
    reasoning: 0,
  };
  private steps = 0;
  private toolCalls = 0;
  private outcome = "unfinished";
  // Metabase stores a turn's text parts joined with nothing between them, so each text after the first starts a new
  // paragraph itself.
  private wroteText = false;
  private readonly situation: Situation;
  // Whether this turn put SQL in the person's editor.
  private wroteSql = false;

  constructor(request: TurnRequest, signal: AbortSignal) {
    this.request = request;
    this.signal = signal;
    this.situation = {
      sqlBox: request.profile === "sql",
      editor: editorBuffer(request.context),
    };
    const earlierTurns = request.history.filter(
      (entry) => entry.role === "user",
    ).length;
    this.turns = earlierTurns + 1;
    this.earlier = earlierItems(
      loadConversation(request.conversationId),
      earlierTurns,
      request.history,
    );
    this.items = [{ role: "user", content: request.message }];
  }

  async *run(): AsyncGenerator<Part> {
    const tools = await MetabaseTools.connect(
      this.request.mcp.url,
      this.request.mcp.token,
      this.signal,
    );
    // The prompt box shows one line, so it has no hand-off; SQL goes to the editor only when one is open.
    const { sqlBox, editor } = this.situation;
    const functionTools = [
      ...tools.tools,
      ...(sqlBox ? [] : [HAND_OFF_TOOL]),
      ...(editor ? [WRITE_SQL_TOOL] : []),
    ];
    try {
      yield* this.loop(functionTools, tools);
    } finally {
      await tools.close();
    }
  }

  private async *loop(
    functionTools: FunctionTool[],
    tools: MetabaseTools,
  ): AsyncGenerator<Part> {
    for (let step = 1; step <= MAX_STEPS; step++) {
      yield { type: "start" };
      const reply = await this.step(functionTools);
      yield this.usagePart();
      yield* this.textParts(reply);
      const calls = reply.tool_calls ?? [];
      if (calls.length === 0) {
        this.outcome = "answered";
        return;
      }
      const handOff = calls.find((call) => call.name === HAND_OFF_TOOL_NAME);
      if (handOff) {
        yield* this.handOff(calls, handOff);
        return;
      }
      yield* this.runCalls(calls, tools);
      // In the prompt box, SQL in the editor is the answer.
      if (this.situation.sqlBox && this.wroteSql) {
        this.outcome = "wrote SQL";
        return;
      }
    }
    if (this.situation.sqlBox) {
      const text = sqlBoxOutOfSteps();
      this.items.push({ role: "assistant", content: text });
      this.outcome = "out of steps";
      yield this.textPart(`out-of-steps-${this.started}`, text);
      return;
    }
    // Every round is used: the model says what it found, and the person gets the way to Claude.ai.
    yield { type: "start" };
    const reply = await this.step(functionTools, {
      note: WRAP_UP,
      overrides: { tool_choice: "none" },
    });
    yield this.usagePart();
    yield* this.textParts(reply);
    const text = handOffText(
      this.request.message,
      "This needs more steps than I take for one question; Claude.ai can finish it.",
      this.siteUrl(),
    );
    this.items.push({ role: "assistant", content: text });
    this.outcome = "out of steps";
    yield this.textPart(`hand-off-${this.started}`, text);
  }

  private async step(
    functionTools: FunctionTool[],
    {
      note,
      overrides,
    }: { note?: string; overrides?: Record<string, unknown> } = {},
  ): Promise<RouterReply> {
    this.steps++;
    const input: Item[] = [
      { role: "developer", content: instructions(MAX_STEPS, this.situation) },
      ...this.earlier,
      // This message with what the person is looking at; it is stored without it.
      { role: "user", content: turnMessage(this.request) },
      ...this.items.slice(1),
      ...(note ? [{ role: "developer", content: note }] : []),
    ];
    const reply = await callRouter(
      { route: ROUTE, app: APP, input, tools: functionTools, overrides },
      this.signal,
    );
    this.items.push(...(reply.output ?? []));
    this.addUsage(reply);
    return reply;
  }

  private *textParts(reply: RouterReply): Generator<Part> {
    const messages = (reply.output ?? []).filter(
      (item) => item.type === "message",
    );
    for (const [index, message] of messages.entries()) {
      const content = Array.isArray(message.content) ? message.content : [];
      const text = content
        .map((part: { text?: string }) => part.text ?? "")
        .join("");
      if (text) {
        yield this.textPart(
          String(message.id ?? `${this.started}-${this.steps}-${index}`),
          text,
        );
      }
    }
  }

  private textPart(id: string, text: string): Part {
    const part: Part = {
      type: "text",
      id,
      text: this.wroteText ? `\n\n${text}` : text,
    };
    this.wroteText = true;
    return part;
  }

  private *handOff(
    calls: FunctionCall[],
    handOff: FunctionCall,
  ): Generator<Part> {
    const args = parseArguments(handOff.arguments) ?? {};
    for (const call of calls) {
      this.items.push({
        type: "function_call_output",
        call_id: call.call_id,
        output:
          call === handOff
            ? "The person was shown the link to Claude.ai."
            : "Not run: the request was handed off to Claude.ai.",
      });
    }
    const text = handOffText(
      typeof args.question === "string" && args.question.trim()
        ? args.question
        : this.request.message,
      typeof args.reason === "string" ? args.reason : "",
      this.siteUrl(),
    );
    this.items.push({ role: "assistant", content: text });
    this.outcome = "handed off";
    yield this.textPart(`hand-off-${this.started}`, text);
  }

  private async *runCalls(
    calls: FunctionCall[],
    tools: MetabaseTools,
  ): AsyncGenerator<Part> {
    const prepared = calls.map((call) => ({
      call,
      args: parseArguments(call.arguments),
    }));
    for (const { call, args } of prepared) {
      yield { type: "tool-input-start", id: call.call_id, function: call.name };
      yield {
        type: "tool-input",
        id: call.call_id,
        function: call.name,
        arguments: args ?? call.arguments,
        title: toolTitle(call.name),
      };
    }
    // The calls of one step are independent of each other, so they run together. A call only fails when the person
    // stops the reply; the calls that finished keep their results, so the next message knows what was done.
    const settled = await Promise.allSettled(
      prepared.map(({ call, args }) => this.runCall(call, args, tools)),
    );
    const results = settled.map((outcome) =>
      outcome.status === "fulfilled"
        ? outcome.value
        : { output: STOPPED_OUTPUT, isError: true },
    );
    for (const [index, { call }] of prepared.entries()) {
      this.toolCalls++;
      this.items.push({
        type: "function_call_output",
        call_id: call.call_id,
        output: results[index].output,
      });
    }
    const stopped = settled.find((outcome) => outcome.status === "rejected");
    if (stopped) {
      throw stopped.reason;
    }
    for (const [index, { call, args }] of prepared.entries()) {
      const result = results[index];
      const shown = result.output.slice(0, MAX_PANEL_OUTPUT_CHARS);
      yield result.isError
        ? {
            type: "tool-output",
            id: call.call_id,
            error: { message: shown || "The tool failed." },
          }
        : { type: "tool-output", id: call.call_id, result: { output: shown } };
      // SQL for the editor goes to Metabase as a code edit, which the editor shows as a proposed change.
      const { editor } = this.situation;
      if (call.name === WRITE_SQL_TOOL_NAME && !result.isError && editor) {
        this.wroteSql = true;
        yield codeEditPart(editor, String(args?.sql));
      }
    }
  }

  private runCall(
    call: FunctionCall,
    args: Record<string, unknown> | null,
    tools: MetabaseTools,
  ): Promise<ToolResult> | ToolResult {
    if (!args) {
      return {
        output:
          "The arguments were not valid JSON. Send the call again with a JSON object.",
        isError: true,
      };
    }
    if (call.name === HAND_OFF_TOOL_NAME) {
      return { output: "Call hand_off_to_claude on its own.", isError: true };
    }
    if (call.name === WRITE_SQL_TOOL_NAME) {
      return writeSqlResult(this.situation.editor, args);
    }
    if (touchesCustomGraph(args)) {
      return {
        output: `MetaBrain doesn't build or edit custom graphs. Hand this request off with ${HAND_OFF_TOOL_NAME}.`,
        isError: true,
      };
    }
    return tools.call(call.name, args, this.signal);
  }

  // MetaDefense's address (Metabase's Site URL): its MCP endpoint is the Site URL plus /api/mcp.
  private siteUrl(): string {
    return this.request.mcp.url.replace(/\/api\/mcp\/?$/, "");
  }

  private addUsage(reply: RouterReply) {
    this.usage.model = reply.model || this.usage.model;
    this.usage.prompt += reply.usage?.prompt_tokens ?? 0;
    this.usage.completion += reply.usage?.completion_tokens ?? 0;
    this.usage.cached += reply.usage?.cached_tokens ?? 0;
    this.usage.reasoning += reply.usage?.reasoning_tokens ?? 0;
  }

  // The turn's tokens so far, sent after every step: Metabase takes each usage part as the running total of its model
  // and the last step's size as the difference from the one before (`metabase.metabot.self.core`), which is how it
  // measures how full the conversation is.
  private usagePart(): Part {
    return {
      type: "usage",
      model: `llm-router/${this.usage.model || ROUTE}`,
      usage: {
        promptTokens: this.usage.prompt,
        completionTokens: this.usage.completion,
        cacheCreationTokens: 0,
        cacheReadTokens: this.usage.cached,
      },
    };
  }

  // Stores what this message added, whatever happened, so the next message builds on it.
  save() {
    if (this.signal.aborted && this.outcome === "unfinished") {
      this.outcome = "stopped";
    }
    console.log("Turn finished", {
      conversationId: this.request.conversationId,
      outcome: this.outcome,
      steps: this.steps,
      toolCalls: this.toolCalls,
      seconds: Math.round((Date.now() - this.started) / 1000),
      model: this.usage.model,
      promptTokens: this.usage.prompt,
      cachedTokens: this.usage.cached,
      completionTokens: this.usage.completion,
      reasoningTokens: this.usage.reasoning,
    });
    try {
      saveConversation(
        this.request.conversationId,
        [...this.earlier, ...withOpenCallsClosed(this.items)],
        this.turns,
      );
    } catch (error) {
      console.error("Could not store the conversation", {
        conversationId: this.request.conversationId,
        error,
      });
    }
  }
}

// What the conversation said before this message. The stored conversation has the tool calls and results; it is
// used when it has exactly the turns Metabase has (a reply Metabase dropped and asked again, or a conversation this
// service never saw, takes Metabase's own text history instead).
function earlierItems(
  stored: StoredConversation | null,
  earlierTurns: number,
  history: HistoryEntry[],
): Item[] {
  if (stored && stored.turns === earlierTurns) {
    return stored.items;
  }
  return history.map(({ role, text }) => ({ role, content: text }));
}

// A call left without its output (the person stopped the reply between the model's answer and the calls) gets one,
// since every call needs one.
function withOpenCallsClosed(items: Item[]): Item[] {
  const answered = new Set(
    items
      .filter((item) => item.type === "function_call_output")
      .map((item) => item.call_id),
  );
  const closed: Item[] = [];
  for (const item of items) {
    closed.push(item);
    if (item.type === "function_call" && !answered.has(item.call_id)) {
      closed.push({
        type: "function_call_output",
        call_id: item.call_id,
        output: STOPPED_OUTPUT,
      });
    }
  }
  return closed;
}

// What write_sql_to_editor tells the model; the code edit itself is sent once the call's output is.
function writeSqlResult(
  editor: EditorBuffer | null,
  args: Record<string, unknown>,
): ToolResult {
  if (!editor) {
    return {
      output:
        "The person has no SQL editor open; show the SQL in your reply instead.",
      isError: true,
    };
  }
  if (typeof args.sql !== "string" || !args.sql.trim()) {
    return { output: "Send the complete query in sql.", isError: true };
  }
  return {
    output:
      "The SQL is in the person's editor as a proposed change, for them to accept or reject.",
    isError: false,
  };
}

function parseArguments(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

// Whether a call makes a custom graph or changes one's code, anywhere in its arguments: a display of ma_graph, or the
// graph code setting (an update to an existing graph's code needs no display).
function touchesCustomGraph(value: unknown): boolean {
  if (value === CUSTOM_GRAPH_DISPLAY) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(touchesCustomGraph);
  }
  if (value && typeof value === "object") {
    return (
      Object.hasOwn(value, CUSTOM_GRAPH_CODE_SETTING) ||
      Object.values(value).some(touchesCustomGraph)
    );
  }
  return false;
}
