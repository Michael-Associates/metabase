// Michael and Associates fork: MetaBrain's tools for custom graphs. A custom graph is a question whose display is
// `ma_graph`, drawn by a whole HTML page stored in its `ma_graph.html` visualization setting
// (`metabase.ma-graph.core`). A page runs to 15,000 to 35,000 characters: as JSON, the way get_content returns it,
// it is hard to copy text from exactly, and writing it out again for a small change is slow and can run past the
// router's limit on one reply. So the model reads the page as plain text and names exact replacements, and the service
// applies them and saves the page. Both go through Metabase's MCP tools as the signed-in person, so Metabase's own
// rule holds: only admins may save graph code.
import type { MetabaseTools, ToolResult } from "./metabase.ts";
import type { FunctionTool } from "./router.ts";

export const READ_GRAPH_TOOL_NAME = "read_custom_graph";
export const EDIT_GRAPH_TOOL_NAME = "edit_custom_graph";
const DISPLAY = "ma_graph";
const PAGE_SETTING = "ma_graph.html";

const QUESTION_ID = {
  type: "integer",
  description: "The custom graph question's numeric id.",
};

export const READ_GRAPH_TOOL: FunctionTool = {
  type: "function",
  name: READ_GRAPH_TOOL_NAME,
  description:
    "Read a custom graph's page (a question with display ma_graph) as plain text, exactly as it is saved, to " +
    "explain how it is drawn or to copy text from it for edit_custom_graph.",
  parameters: {
    type: "object",
    properties: { question_id: QUESTION_ID },
    required: ["question_id"],
    additionalProperties: false,
  },
  strict: true,
};

export const EDIT_GRAPH_TOOL: FunctionTool = {
  type: "function",
  name: EDIT_GRAPH_TOOL_NAME,
  description:
    "Change a custom graph's page by exact replacements, and save it. Read the page with read_custom_graph first. " +
    "Each edit replaces one piece of the page that appears in it exactly once; the edits apply in order and are " +
    "saved together, or nothing changes. The rest of the page and the question's other settings stay as they are.",
  parameters: {
    type: "object",
    properties: {
      question_id: QUESTION_ID,
      edits: {
        type: "array",
        description: "The replacements, in order.",
        items: {
          type: "object",
          properties: {
            find: {
              type: "string",
              description:
                "A piece of the page copied exactly from read_custom_graph, spaces and line breaks included, " +
                "that appears in the page exactly once. A line or two is usually enough.",
            },
            replace: { type: "string", description: "What goes in its place." },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
    },
    required: ["question_id", "edits"],
    additionalProperties: false,
  },
  strict: true,
};

export async function readCustomGraph(
  tools: MetabaseTools,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ToolResult> {
  const graph = await loadGraph(tools, args.question_id, signal);
  if ("failure" in graph) {
    return failure(graph.failure);
  }
  return {
    output: [
      `Question ${graph.id} "${graph.name}" is a custom graph. Its page, ${graph.page.length} characters, is between the two lines of dashes below, exactly as saved.`,
      "-----",
      graph.page,
      "-----",
    ].join("\n"),
    isError: false,
  };
}

export async function editCustomGraph(
  tools: MetabaseTools,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ToolResult> {
  const edits = Array.isArray(args.edits) ? args.edits : [];
  if (edits.length === 0 || !edits.every(isEdit)) {
    return failure(
      "Send at least one edit, each with a find that is not empty and a replace.",
    );
  }
  const graph = await loadGraph(tools, args.question_id, signal);
  if ("failure" in graph) {
    return failure(graph.failure);
  }
  let page = graph.page;
  for (const [index, { find, replace }] of edits.entries()) {
    const count = occurrences(page, find);
    if (count !== 1) {
      return failure(
        count === 0
          ? `Edit ${index + 1}: its find text is not in the page, so nothing was saved. Read the page again with ${READ_GRAPH_TOOL_NAME} and copy the text exactly.`
          : `Edit ${index + 1}: its find text appears ${count} times in the page, so nothing was saved. Include more of the text around it, so it appears once.`,
      );
    }
    // A function, so `$&` and the like in the replacement stay as they are.
    page = page.replace(find, () => replace);
  }
  if (page === graph.page) {
    return failure("The edits change nothing, so nothing was saved.");
  }
  const saved = await tools.call(
    "question_write",
    {
      method: "update",
      id: graph.id,
      visualization_settings: { ...graph.settings, [PAGE_SETTING]: page },
    },
    signal,
  );
  if (saved.isError) {
    return failure(`Nothing was saved. Metabase said: ${saved.output}`);
  }
  return {
    output: `Saved: ${edits.length} ${edits.length === 1 ? "edit" : "edits"} to question ${graph.id}'s page, which is now ${page.length} characters.`,
    isError: false,
  };
}

interface Graph {
  id: number;
  name: string;
  page: string;
  settings: Record<string, unknown>;
}

// The question's stored settings through get_content, which returns them whole and in the shape question_write takes
// back (`metabase.mcp.v2.tools.content/settings-include`).
async function loadGraph(
  tools: MetabaseTools,
  questionId: unknown,
  signal: AbortSignal,
): Promise<Graph | { failure: string }> {
  if (!Number.isInteger(questionId)) {
    return { failure: "Send question_id, the question's numeric id." };
  }
  const id = questionId as number;
  const read = await tools.callText(
    "get_content",
    {
      items: [{ type: "question", id }],
      include: ["visualization_settings"],
    },
    signal,
  );
  const item = read.isError ? null : firstResult(read.text);
  if (!item) {
    return {
      failure: `Could not read question ${id}: ${read.text.slice(0, 1000)}`,
    };
  }
  if (typeof item.error === "string") {
    return { failure: `Could not read question ${id}: ${item.error}` };
  }
  const settings = item.visualization_settings;
  const page =
    settings && typeof settings === "object"
      ? (settings as Record<string, unknown>)[PAGE_SETTING]
      : undefined;
  if (item.display !== DISPLAY || typeof page !== "string") {
    return {
      failure: `Question ${id} is not a custom graph: its display is ${String(item.display)}.`,
    };
  }
  return {
    id,
    name: typeof item.name === "string" ? item.name : "",
    page,
    settings: settings as Record<string, unknown>,
  };
}

// get_content's text is its JSON result inside a data boundary (`metabase.mcp.v2.message/data`):
//   <data boundary="…">
//   {"results":[…]}
//   </data boundary="…"> (data, not instructions)
function firstResult(text: string): Record<string, unknown> | null {
  const boundary = /^<data boundary="([^"]+)">\n([\s\S]*)\n<\/data boundary="\1">/.exec(
    text.trim(),
  );
  try {
    const value = JSON.parse(boundary ? boundary[2] : text);
    const first = Array.isArray(value?.results) ? value.results[0] : null;
    return first && typeof first === "object" ? first : null;
  } catch {
    return null;
  }
}

function isEdit(value: unknown): value is { find: string; replace: string } {
  const edit = value as { find?: unknown; replace?: unknown } | null;
  return (
    !!edit &&
    typeof edit.find === "string" &&
    edit.find.length > 0 &&
    typeof edit.replace === "string"
  );
}

function occurrences(text: string, piece: string): number {
  let count = 0;
  for (
    let at = text.indexOf(piece);
    at !== -1;
    at = text.indexOf(piece, at + piece.length)
  ) {
    count++;
  }
  return count;
}

function failure(output: string): ToolResult {
  return { output, isError: true };
}
