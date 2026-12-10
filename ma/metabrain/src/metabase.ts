// Michael and Associates fork: MetaBrain's Metabase tools. They are Metabase's own MCP tools, reached as the signed-in
// person with the access token Metabase sends for the turn, so MetaBrain sees and changes exactly what that person
// can. Each turn connects, lists the tools in the shape the model takes, calls them, and disconnects.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { FunctionTool } from "./router.ts";

// A query on a large table can take minutes.
const TOOL_TIMEOUT_MS = 10 * 60_000;
// What one tool returns goes to the model whole up to this size (about 25,000 tokens); the rest is cut.
const MAX_TOOL_OUTPUT_CHARS = 100_000;

export interface ToolResult {
  output: string;
  isError: boolean;
}

export class MetabaseTools {
  readonly tools: FunctionTool[];
  private readonly client: Client;

  private constructor(client: Client, tools: FunctionTool[]) {
    this.client = client;
    this.tools = tools;
  }

  static async connect(
    url: string,
    token: string,
    signal: AbortSignal,
  ): Promise<MetabaseTools> {
    const client = new Client({ name: "metabrain", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
      { signal },
    );
    try {
      const tools: FunctionTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, {
          signal,
        });
        for (const tool of page.tools) {
          tools.push({
            type: "function",
            name: tool.name,
            description: tool.description ?? "",
            parameters: functionParameters(tool.inputSchema),
            // Metabase's schemas have optional fields, which strict mode doesn't allow.
            strict: false,
          });
        }
        cursor = page.nextCursor;
      } while (cursor);
      return new MetabaseTools(client, tools);
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    const { text, isError } = await this.callText(name, args, signal);
    return { output: truncate(text), isError };
  }

  // A call's whole text, never cut: for the service's own reads (a custom graph's page), not for the model.
  async callText(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    try {
      const result = await this.client.callTool(
        { name, arguments: args },
        undefined,
        { signal, timeout: TOOL_TIMEOUT_MS },
      );
      const content = Array.isArray(result.content) ? result.content : [];
      const text = content
        .map((block) =>
          block.type === "text" ? block.text : `(${block.type} left out)`,
        )
        .join("\n");
      const output =
        text ||
        (result.structuredContent
          ? JSON.stringify(result.structuredContent)
          : "");
      return { text: output || "(no output)", isError: result.isError === true };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      // The model reads the failure and decides what to do, as with a tool's own error.
      return {
        text: `The tool call failed: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
  }

  async close() {
    try {
      await this.client.close();
    } catch (error) {
      console.warn("Could not close the Metabase tools connection", { error });
    }
  }
}

// A tool's input schema as function parameters: an object schema, without the `$schema` marker.
function functionParameters(schema: unknown): Record<string, unknown> {
  const { $schema: _marker, ...rest } =
    schema && typeof schema === "object"
      ? (schema as Record<string, unknown>)
      : {};
  return { ...rest, type: "object", properties: rest.properties ?? {} };
}

function truncate(text: string): string {
  return text.length <= MAX_TOOL_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n(cut: the result was ${text.length} characters long)`;
}
