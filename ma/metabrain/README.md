# MetaBrain

The service behind the chat panel of MetaDefense, our Metabase fork. It runs
its own agent loop in place of Metabot's: each step goes through the firm's
LLM Router (route `analytics`), and the only tools are Metabase's own MCP
tools, as the signed-in person. `src/metabase/metabot/metabrain.clj` is the
Metabase side.

- `POST /turn`: one chat turn. Metabase sends the message, the chat context,
  the conversation so far and an MCP access token for the person; the
  response streams one JSON part per line.
- `POST /title`: a new conversation's title, from its first message (route
  `classify`).
- `GET /health`.

Both POSTs need `Authorization: Bearer <METABRAIN_SECRET>`.

## How a turn runs

- `src/turn.ts`: the loop. Each step sends the whole conversation to the
  router (Bedrock's Responses endpoint stores nothing), runs the tools the
  model asks for (the calls of one step run together), and sends their
  results back, until the model answers.
- MetaBrain is the quick helper; Claude.ai with the Metabase connector is the
  firm's main AI tool. The model hands a request off (`src/handoff.ts`) when it
  is a deep analysis, a large build or a whole report as a custom graph. A
  message gets at most 10 rounds of tool calls; after that the model says what
  it found and
  the reply ends with the hand-off. The service writes the hand-off: a link
  that opens Claude.ai with the question typed in (MetaDefense paths in it
  become full links), and the question itself.
- Custom graphs (`src/graphs.ts`; display `ma_graph`, a question drawn by its
  own HTML page in `ma_graph.html`): MetaBrain explains, changes and builds
  them, after reading Metabase's `custom-graphs` guide (`learn`).
  `read_custom_graph` gives the model a graph's page as plain text, and
  `edit_custom_graph` applies exact replacements to it and saves it, so a small
  change never means writing a 15,000 to 35,000 character page out again (and
  never runs past the router's limit on one reply). Both use Metabase's MCP
  tools as the person, so only admins can save a page, as everywhere else.
- The SQL editor (`src/editor.ts`): when the person has one open, MetaBrain
  gets `write_sql_to_editor`, which sends Metabase a `code_edit` part; the
  editor shows the SQL as a proposed change. In the `sql` profile (the
  editor's prompt box and its "fix it" button) writing the SQL ends the turn,
  there is no hand-off (the box shows one line, without links), and an answer
  without SQL shows as a short message. An editor that takes no proposed
  changes sends no editor context; MetaBrain then says what to change.
- `src/conversations.ts`: each conversation is stored on the volume, so a
  follow-up builds on the queries already run. Earlier turns are stored
  compact (no reasoning items, tool results cut to their start), the newest
  turns are kept when a conversation grows long, and Metabase's own text
  history is used instead when the stored one doesn't match it.
- `src/router.ts`: a rate limit or a router or Bedrock failure waits and tries
  again after 30, 60, then 120 seconds.

## Configuration

- `METABRAIN_SECRET`: shared with Metabase (`MB_MA_METABRAIN_SECRET`).
- `METABRAIN_ROUTER_KEY`: MetaBrain's own LLM Router key (in Bitwarden, IT
  Admin). Its spending shows in the router's log as app `metabrain` (and
  `metabrain_title`).
- `METABRAIN_ROUTER_URL` (default: MetaBrain's router webhook).
- `METABRAIN_CLAUDE_CONNECTOR` (default `M&A Metabase MCP`): the name of this
  Metabase's connector in Claude.ai, which the hand-off tells people to turn
  on.
- `METABRAIN_DATA_DIR` (default `/data`): a volume.
- `PORT` (default 8080).

Railway builds the `Dockerfile` here from `ma-main`. Node 22.18 or later runs
the TypeScript sources directly; `npm run check` type-checks them.
