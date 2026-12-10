// Michael and Associates fork: how MetaBrain's tool calls read in the chat panel's steps.
import { WRITE_SQL_TOOL_NAME } from "./editor.ts";
import { EDIT_GRAPH_TOOL_NAME, READ_GRAPH_TOOL_NAME } from "./graphs.ts";
import { HAND_OFF_TOOL_NAME } from "./handoff.ts";

const TITLES: Record<string, string> = {
  search: "Searching MetaDefense",
  browse_collection: "Looking in a collection",
  browse_data: "Looking at the data",
  get_content: "Reading",
  get_parameter_values: "Reading filter values",
  glossary: "Reading the glossary",
  learn: "Reading a guide",
  execute_query: "Running a query",
  execute_sql: "Running SQL",
  run_saved_question: "Running a saved question",
  question_write: "Saving a question",
  metric_write: "Saving a metric",
  measure_write: "Saving a measure",
  segment_write: "Saving a segment",
  dashboard_write: "Working on a dashboard",
  document_write: "Writing a document",
  collection_write: "Working on a collection",
  duplicate_content: "Duplicating",
  bookmark_content: "Bookmarking",
  alert_write: "Setting up an alert",
  subscription_write: "Setting up a subscription",
  [HAND_OFF_TOOL_NAME]: "Handing off to Claude.ai",
  [WRITE_SQL_TOOL_NAME]: "Writing SQL in the editor",
  [READ_GRAPH_TOOL_NAME]: "Reading a custom graph",
  [EDIT_GRAPH_TOOL_NAME]: "Changing a custom graph",
};

export function toolTitle(name: string): string {
  return TITLES[name] ?? `Using ${name.replaceAll("_", " ")}`;
}
