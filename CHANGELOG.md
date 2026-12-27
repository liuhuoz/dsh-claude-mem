# Changelog

Fork of [Bleed00/dsh-claude-mem](https://github.com/Bleed00/dsh-claude-mem), starting from upstream 0.1.5.

## 1.5.7

### Changed

- `engines.dsh` now admits the DSH 0.4 line: the upper bound moves from `<0.4.0-0` to `<0.5.0-0`, so DSH 0.4 releases accept and load the plugin.

## 1.5.6

### Fixed

- The read-only memory-mode seats work with newer DSH releases, which moved the command Remote to the `remote:commands` service key. The client injects both `remote:commands` and the legacy `remote.commands` spelling and lets the first runtime-supported activation own the four seats, so older DSH releases keep the control and newer runtimes register it once.

## 1.5.5

### Added

- My Rules now picks up claude-mem's own merge suggestions. Active rules the worker reports as similar (`similarTo`) are grouped against the same scope and trigger into up to 20-source candidates; the merge button carries a count bubble, and merge mode lists each candidate as a numbered chip. A chip replaces the selection with that group and opens the merge dialog directly; cancelling keeps the group picked. The chips expose the grouped requirements, semantic/match score and default kept rule in their tooltip, accessible name and — for the semantic note or percentage — the dialog itself.
- The merge dialog now chooses which source stays: clicking a source card or its "Use this one" button sets it as the kept rule (`intoRuleId`). The highlight border, "Kept as result" tag, kept-rule subtitle, requirement editor and preview all follow that choice, and the selected rule is what the submit keeps; candidate groups start with their anchor kept, plain manual picks start as a new rule. "Create a new rule instead" clears the kept target without losing the draft, and a requirement a click replaced can be undone. Source cards are a keyboard-accessible radio group, and dialogs trap focus, close on Escape and return focus to the control that opened them.

### Changed

- The Rules view and merge contract follow claude-mem's official work-view payload: rule records project `scopeId`, `mergeVersion`, `similarTo`, `records` and an object-shaped `replacedBy`, with scope tier and name derived from `ruleScopes` instead of the rule itself. Merges post to `/api/work-view/rules` with `action:"merge"`, `sourceRuleIds`, `sourceVersions` and the optional `intoRuleId`; the client no longer sends `quotes` or uses the old split merge route.
- The merge dialog's evidence is read-only: it lists each source rule's own `quotes` exactly as the worker returned them and no longer offers quote checkboxes or walks `replacedBy` ancestors. Quote aggregation, occurrence discounting and the generated `MY-RULES.md` are the server's job. For older workers the host-side fallback implements the same official semantics — scope/trigger validation, version conflicts, keeping the chosen target's id and attribution, archiving the other sources, deduplicating quotes (newest time, up to three), discounting overlaps and rendering the file with the official grouping and owner-over-approved precedence.

### Fixed

- Merge sources are gated to current rules in the same scope and normalised trigger (`on`, `off` or `suggested`, all carrying a `mergeVersion`), the dialog locks the shared scope and condition, and conflicts (409) refresh the snapshot and make the user reselect changed sources. Rule field limits, merge status handling and shared validation now match upstream's contract.

## 1.5.4

### Fixed

- The overview's vector-search pill reads `/api/search/status` instead of the retired `/api/chroma/status`, maps its states to localized labels (standby, installing, loading, ready, unavailable, not enabled) and shows `indexed/total` progress with the model or reason on hover; the panel no longer shows a blank badge from the old `chroma: null` reading.

## 1.5.3

### Changed

- The plugin admits the DSH 0.3 line: the compatibility range is now `>=0.2.1-rc.2 <0.4.0-0`, and `zod` stays a caret dependency that the host bundle leaves unbundled, so the host resolves the plugin's own copy instead of sharing one.
- The panel's bridge routes declare an anonymous policy. DSH 0.3 defaults an undeclared route to `required` and answers it with a 503 before the handler runs, which left the panel's data routes unreachable on that line.

### Fixed

- The panel's data routes no longer fail shut when the host connection service cannot judge a page request. An explicit rejection is still honoured; an answer this plugin cannot read now falls back to the host's loopback Host/Origin fence instead of turning the request into a 503. On DSH 0.3 this had emptied the overview, distribution, sessions and rules tabs while the sidebar row itself rendered.
- The overview's summary card reads the newest summary across projects instead of the newest one in the visible session list.

## 1.5.2

### Added

- Rules can be merged from the panel: pick two or more approved rules or waiting suggestions, seed the text from any of them, keep up to three quotes from the deduplicated evidence the replacement chain carries, and confirm. The merge lands as one transaction — the new rule plus a `replaced` copy of each source — so it is never visible half-applied, and `MY-RULES.md` is rewritten from the merged rows immediately.
- The merged rule carries the same bounds as any other rule: a 600-character requirement, a 300-character condition, an 80-character scope name and three quotes. The merge dialog states the 2 000-character entry cap and what happens past it.

### Changed

- The session-context headings follow claude-mem's current Chinese wording: 调查内容, 收获认知 and 后续计划 (已完成 and 备注 were already right). The English wording is unchanged.

### Fixed

- The session context is no longer injected twice around a resume or a restart: an in-flight injection is claimed before awaiting the worker, and the durable next-step inbox is reconciled before the block is built.

## 1.5.0

### Added

- A Rules tab in the panel over the rules claude-mem learns from past sessions: the approved rules in use, the suggestions waiting for a decision, and the ones already ignored. Each section searches from its header and expands in place, a rule lists the evidence behind it with its kind and its strength, and the tab shows whether the rules file is injected plus the generated file itself.
- A rule is decided from its card — approved, ignored, put back, switched on or off — and edited in a dialog carrying the scope (everywhere, a project, or a named situation), the condition and the requirement. The dialog holds the bounds the worker enforces: an 80-character scope name, a 300-character condition and a 600-character requirement.
- A rule is created from the approved section. The new card is held at the top of the list and scrolled into view, so the save is visible at the moment it lands.

### Changed

- The tab is named in each locale — 偏好规则 in Chinese, Rules in English — instead of the My Rules wording it carried before, and its cards, controls and dialogs are the panel's card system rather than a form of their own.
- A request to open the panel on a tab now knows the Rules tab, so that tab can be opened directly instead of falling back to another one.

### Fixed

- A requirement of up to 600 characters is accepted again. The bridge and the editor cut at 200 — a misreading of the worker's own bound — so a longer rule was refused here with a 400 while the worker would have kept it, and the copy stating the limit said 200 too.
- A scope name past the worker's 80 characters is refused in the bridge beside the other bounds, instead of reaching the worker and coming back with no field named.

## 1.4.1

### Added

- A quick settings card on the plugin's own row on the Plugins page: the sidebar switch, the worker address with its connection test, the worker auto-start switch, and the door to the full configuration, which opens the panel on its settings tab. The block folds and arrives folded. The values are the ones the full page edits, written through the same configuration scope, so the two surfaces cannot disagree; a changed address has to pass its test before it can be saved.

### Changed

- The fold mark of the advanced settings card moved to `icon.tsx`, so that card and the quick settings card draw the same chevron instead of a text arrow.

## 1.4.0

### Added

- A My Rules switch in the advanced settings, off by default: when it is on, the rules approved on claude-mem's My Rules page are read from `MY-RULES.md` and prepended to each session's initial memory block. DSH does not interpret the `@` import Claude Code uses for that file, so the plugin reads the same generated artifact instead of re-rendering the rules, which keeps both harnesses on exactly the same words.

### Changed

- The observed-tool allowlist and the file-context tool list are pills instead of one comma-separated line: every entry has a remove button, a name longer than 16 characters is shortened for the pill and kept whole in the tooltip, and the comma field stays as the add entry. An empty field still means the built-in default list.
- The panel's GitHub link carries a star.

## 1.3.2

### Changed

- The sessions tab's context card now comes from the worker's summaries endpoint instead of the recent-context block. The block re-rendered a summary into four fields — Investigated and Notes never reached the card — while the viewer shows all six; both now read the same rows, in the viewer's order, with the row's own `created_at` as the stamp. The block stays the fallback for a worker that predates the endpoint.
- The request is the card's headline rather than one of its fields, so its button is gone: it repeated the title verbatim. Investigated and Notes gained the buttons they were missing, in both locales.
- Peer ranges name the host's prerelease lines explicitly (`>=4.1.0 || >=4.2.0-alpha.1`, and the same for `schemastery`), so a 0.2.3-alpha host resolves them.

### Fixed

- The fallback card no longer reads a pending session into the summary above it. claude-mem marks a session whose summary has not landed with a bare `**In Progress**` heading, which is neither a summary heading nor a labelled field, so its request, observations and status became fields of the previous summary and its own timestamp was swallowed. Both headings now end a section.
- A tool failure that carries a code but no message is recorded as a failure instead of throwing inside post-execute. The observation path read `result.error.message` directly; it now normalizes every shape the harness sends.

## 1.3.1

### Added

- The sidebar panel's status row reports whether the MCP server this plugin launches is actually there: `MCP client ready` when `mcp-server.cjs` sits beside the worker script, `MCP client not found` when it does not. The worker's own `MCP on/off` pill only ever described claude-mem's in-process server, so it stayed green while nothing was launchable.

### Fixed

- The MCP tools work again on claude-mem 16.0.1 and later. That release stopped publishing the worker's install path on `/api/health` (upstream #6309), and the plugin resolved `mcp-server.cjs` from that one field, so the three `mem_smart_*` tools and the six `mem_corpus_*` tools all failed with `MEM_MCP_UNAVAILABLE`. The path is now read from the health payload first (older workers) and from the supervisor payload at `/api/admin/doctor` second, which has carried it since 15.16.0.
- A work-state write the worker refused is reported once instead of being retried. `/api/work-state/entries` answers 400 for invalid fields, 403 for a list the viewer may not write, and 409 for a write guard that refused the entry; the delegated-run archive read all three as a worker that might still start, retried three times over 17 seconds and nudged a worker that was already answering. Those statuses now raise `MEM_WRITE_REFUSED` and the archive reports one, while failures that may clear on their own — a dead process, a timeout, a reset connection — keep the retry window.
- The settings health card no longer calls a worker "connected" when this host has nothing to launch. It graded only `mcpReady`, which describes the worker's own in-process MCP, so a healthy worker with a missing install path read as fine and the breakage stayed invisible until a model happened to call an MCP tool. The probe now resolves the same path the client uses and `stat`s `mcp-server.cjs` beside it; nothing there reads as "MCP is not ready".

## 1.3.0

### Added

- A per-session read-only memory mode: the session keeps reading memory (search, context injection, the read tools) but writes none of it back — no session row, no observations, no turn summary, no delegated-run archive. The mode is derived from the `/mem-readonly` record the session log already keeps, folded by a `memReadOnly` projection, switched from the seat the plugin settings choose or with `/mem-readonly`, and it survives restarts and archives.
- The settings page chooses where that control appears: one in-session position (composer tool row, session header, dock row, or off) plus a separate switch for the New Session page. A saved choice moves the control without a reload, and every hint on the page was shortened.

### Changed

- The viewer and repository links moved from the overview tab's footer to the right of the tab strip, so every tab shows them.
- The read-only control follows the panel's card system: the composer keeps a light-outline pill, the header and dock rows drop to a dot and a word, and the settings dropdown matches the card's surface and edge.

### Fixed

- A session that switched its memory mode can reopen again. The mode used to be written as a `claude-mem/read-only` session event; the harness accepts an unknown stored event only when its envelope carries `ignorable: true`, which `Session.append()` cannot set, so every session that had toggled the switch refused to load its own history ("unknown to this harness and not marked ignorable"). The mode now folds the `command/run` record the host writes for `/mem-readonly`, and nothing appends a custom event type.
- A delegated run started from a read-only session no longer writes by itself: the write guard and the turn summary resolve the parent session's mode instead of the child's.

## 1.2.0

### Added

- A four-tab sidebar panel (Overview, Trend, Sessions, Settings) over one host payload, `GET /api/dsh-claude-mem/overview`: a twelve-week activity heatmap, type and project breakdowns, the session list, and the existing settings page behind an opt-in left-rail entry. The page cannot call the worker itself (its origin is refused), so the host gathers worker, database and SQLite-derived numbers once and the panel renders them.
- A twelve-week activity heatmap with a theme-aware intensity ramp, per-cell hover text and a two-column summary (7-day share, active days, longest streak, daily average).
- Daily stacked bars split by observation type or by project over a 7 / 14 / 30-day window: a three-step value scale (0, half and a top rounded to a multiple of twenty), a dated x axis, and a hover that dims every block not under the pointer.
- Composition rings and a project ranking beside the bars; a click on a block, an arc or a ranking row filters the other distribution charts, and picking a heatmap day narrows them to that day.
- The sessions tab renders the newest context injection one field at a time, with the remaining fields one fold away.
- A settings page rebuilt on the panel's card system: four cards, switches on the right, a foldable advanced card, and a save bar pinned to the bottom edge with its result beside the button.

### Changed

- The panel's overview route now admits requests through the host connection service, the same way the sibling host-route plugins do (`admit()`, or `requestRejection()` on hosts that predate it): a caller the app has not authenticated gets its rejection status instead of the memory payload. A host without a reachable connection service keeps the route open, so the panel still renders there. The health probe stays open on purpose — it only reports the worker's own health after the target is narrowed to loopback.
- The panel's own header, gutter, cards and type scale follow the market panel, so it reads as a page of the app rather than one bolted onto it.
- `engines.dsh` now names the prerelease line the host actually publishes (`>=0.2.1-rc.2 <0.3.0-0`); the source typechecks against both 0.2.1-rc.5 and 0.2.0-rc.2.
- README documents the panel: one row per tab, the sidebar entry, and a three-up screenshot strip.

### Fixed

- The overview's savings line no longer blanks out after local midnight. claude-mem stamps its daily telemetry `day` on a UTC clock and only rolls the file when it has something to record, while the aggregator demanded the local date; east of the meridian that dropped the numbers for the first hours of every local day. The day comparison is gone: the panel shows the day the file carries and names it under the line, so a quiet day keeps the last numbers instead of an empty line.
- A hovered composition arc grew past the ring's viewBox and was clipped; the ring now lets its stroke draw outside the frame.
- The tab strip's rule spanned the whole window; it covers only the reading column.
- The daily bars drew no value scale and their date labels drifted away from the columns.
- The settings page's saved notice sat at the far end of the bar instead of beside the button that produced it.

## 1.1.0

### Changed

- Captures now report the plugin's own platform. claude-mem keys a session on `(platform_source, content_session_id)`, so the identity is a constant (`dsh`) carried by every write instead of one the CLI decided: session init and summaries put it on their HTTP bodies, and tool results go straight to `POST /api/sessions/observations`.
- Tool results no longer spawn the `claude-mem` CLI. Direct capture drops the per-call process start (measured 386–650 ms), and because DSH's call id now travels as `tool_use_id`, the raw `tool_uses` backup and the `already_processed` dedupe finally cover this plugin's own captures. A failed direct capture falls back to `claude-mem hook dsh observation`, which keeps platform `dsh` and claude-mem's own spool.
- A delegated run's end is filed through `POST /api/work-state/entries` as the same `agent-lifecycle` entry the upstream SubagentStop hook writes, with `platform_source=dsh`. It retries three times and then drops: the entry is one more piece of My Work evidence, not memory.
- `platformSource` in the config is now a read filter only (empty means every platform's memory); it is no longer written to captures.
- File context no longer spawns the CLI either. A read asks `GET /api/observations/by-file` itself and renders, staleness-checks and dedupes the block here, so one read costs a millisecond-scale request instead of a 386–650 ms process start; the rendered block is byte-for-byte the one the CLI produced. `ops_bash` and `pwsh` are scanned conservatively for the files a read-only command names.
- The read gate consults the same lookup and now requires the file to be unchanged since its newest observation, so a file edited after its notes is no longer denied a full read.
- The file-context tool default shrinks to `read`. `grep` and `glob` no longer attach memory: upstream fed them a pattern-search branch that this change does not implement, so they are documented as unsupported rather than silently doing nothing.

### Notes

- No backfill. Sessions captured before this change stay on `claude`, and an unfiltered read still sees them.

## 1.0.1

### Changed

- LICENSE carries the complete Apache-2.0 text, with copyright lines for Bleed00 and liuhuoz. It held only the short notice before, which made GitHub report "Other" while package.json declared Apache-2.0.
- The install steps drop the pnpm allowBuilds paragraph.

### Notes

- No code change. The release exists so a published tarball can carry the license and the trimmed README.

## 1.0.0

### Changed

- Phase 1 is closed. The surface this fork set out to match — the MCP tools, the hook coverage and the context injection — is complete, and 1.0.0 is the release that says so. It landed across 0.4.0–0.8.3: work state and its post-compaction stand-in, `dumb_search`, `get_tool_uses`, `file-context` and the read gate, `subagent-stop`, failure observations, post-compaction context, the `smart_*` and `corpus_*` tools, and one in-flight context injection per session.
- Tool defaults now live in one place. The config schema kept its own copies of both lists, so what the plugin used could drift from what the settings page and the docs described; the schema now derives from `settings.ts`. The observed-tool default gains `pwsh`, which 0.8.1 documented but the schema never applied.
- `ops_bash` leaves both default lists. It arrives with the dsh-ops tools rather than with the platform, so observing it, and attaching file context after it, is now an explicit opt-in; `bash` joins the file-context default in its place.
- The settings page describes what each switch does, instead of referring to subsystems the page never introduces (injected context, the launcher, an observer model, grammar compilation). Both tool-list fields show the current selection as a line of text instead of a row of tag pills.
- Published to npm as `@liuhuoz/dsh-claude-mem`; the package description is Chinese, and the README installs from the registry first while keeping the GitHub source as the alternative.
- README.md is now Chinese, the English copy moved to README.en.md, and the roadmap chapter moved to ROADMAP.md.

### Notes

- Behaviour is unchanged from 0.8.3 apart from the two default-list corrections above. This is a naming release: Phase 1 is done, so the version stops pretending otherwise.

## 0.8.3

### Fixed

- The context block is injected once per session. Session start and compaction can fire before the first block is delivered — restart, then compact without an intervening turn — and a queued block survives a compaction, so the second injection repeated the same ~10 KB block in the next step. A per-session pending entry now records the message id the harness accepted: the message reappearing in the transcript with that id ends it, a later trigger steps aside and logs the skip, and a 30 minute bound covers a delivery that never reports back.
- The open work state no longer appears twice. `/api/context/inject` already opens the block with it, so the extra `/api/work-state` fetch and its appended section are gone.

## 0.8.2

### Changed

- A compaction now re-injects the block a session starts with, not just the open work state. DSH compacts in place: the summary survives, but the memory context that entered the conversation at session start does not. On `compaction/end` the plugin re-injects `/api/context/inject` — the same block, which already opens with the project's open work state when there is one, so it must not be fetched twice. Session start and compaction now share one function, so the two paths cannot drift apart.
- The `workState` switch is down to what it names: the write permission. Off now only keeps `work_state_write` / `work_state_read` unregistered; the injected context is exactly the same either way, and a compaction always re-injects. The "work state is disabled" notice is gone with it: it existed to paper over injecting state the model could not update.

### Notes

- Compaction no longer depends on `workState`. Turning the switch off used to suppress the post-compaction re-injection entirely.
- Cost: one extra block per compaction, the same block a session already starts with (7-10 KB of timeline in this project's context cache).

## 0.8.1

### Fixed

- Failed tool calls are recorded instead of dropped. The plugin had always sent `PostToolUse` with `is_error: false` and returned early on `result.isError`, so memory held only successful work. A failure now carries the same structured marker claude-mem's other harness adapters send — `tool_response: { is_error: true, error }` on the unchanged `PostToolUse` event — so no second hook event is needed here.
- The default observed-tool list now includes `ops_bash` and `pwsh`. The inherited Claude Code names (`bash`) never matched this host's shell tools, so shell calls sat outside the observation path unless configured by hand.

### Notes

- A failure that carries no body of its own falls back to the tool's error message as the observation text.
- Single trivial failures still get claude-mem's own `<skip_summary reason="noise" />`: they are queued, not forced into an observation.
- Failed reads and edits stay out of the per-file observation index that `fileContextGate` queries, so the gate is unaffected.
- The change lives in the hooks, which load at plugin start: restart DSH to pick it up.

## 0.8.0

### Added

- Nine tools served by claude-mem's own MCP server. Structural reading: `mem_smart_search`, `mem_smart_outline`, `mem_smart_unfold` return symbols, outlines and single-symbol source instead of whole files. Knowledge corpora: `mem_corpus_list`, `mem_corpus_build`, `mem_corpus_prime`, `mem_corpus_query`, `mem_corpus_rebuild`, `mem_corpus_reprime`.
- The server is not searched for. The worker is the single source of truth for an installation: its health payload names the script it runs from, and `mcp-server.cjs` ships beside it, so one path join replaces any cache or registry scanning.
- A small MCP stdio client (`src/mcp.ts`) speaks the protocol and nothing else; where the server lives and which environment it needs are the adapter's decisions. One process per call, one deadline, typed failures.
- Two switches, `smart` and `corpora` (both on), with a settings-page section of their own.

### Notes

- The smart tools are scoped to the session's working directory, following claude-mem's own rule; a path outside it is refused by the server.
- A grammar is compiled the first time a language is used, which needs a C toolchain in the environment. When it is missing the tools answer with claude-mem's own diagnostic instead of failing — the same message a Claude Code user would see.
- Tools are registered when the plugin loads, so flipping a switch takes effect after DSH restarts.

## 0.7.0

### Added

- Subagent observation: tool calls made inside a delegated run are stored on the parent session and tagged with `agent_id` / `agent_type`, so memory keeps the work without pretending the subagent is a session of its own.
- Subagent archiving: `subagent/end` drives claude-mem's own `SubagentStop` hook, which records the run in its `agent-lifecycle` work state. A run that disappears without `end` (a thrown run) is archived on `agent/disposed`.
- `subagent` and `subagent_fork` joined the observed-tool defaults, so the parent's tool result — the subagent's answer, including a failure — is recorded like any other call.
- A `subagents` switch (on by default) governs all three stages above.

### Notes

- A subagent is not a memory session: the parent is what a user reads. Nothing is injected into a subagent; what it may know is the parent's or the preset's decision.
- The SubagentStop payload mirrors Claude Code's input field for field, `last_assistant_message` included. claude-mem currently keeps only the identity from that payload; what it does with the rest is its own policy, not this adapter's decision. `stopReason` has no Claude Code counterpart, so it stays out.
- `session-end` stays unimplemented: DSH has no clean session-over signal and summarising already happens on every turn.

## 0.6.0

### Added

- File context: after a read-like tool call, the plugin asks claude-mem's `file-context` hook what memory already knows about that file and attaches the answer to the next step through `agent/pre-step`. Covers `read` by default, plus `ops_bash` / `pwsh` / `grep` / `glob` when enabled.
- An optional read gate (`fileContextGate`, off by default): a full read of a file at or above 32 KB that the worker already has observations for is denied in `tools/pre-execute`, with a reason that points at offset/limit reads and `mem_search`. DSH already caps one read at about 50 KB and resumes with `offset`/`limit`, so the gain is small — hence the default. Narrowed reads, prose and configuration files, and any file the user names in their prompt always pass.

### Notes

- The translation layer only renames the tool and normalises its arguments (MSYS drive paths included); path extraction, the mtime gate and the `file_context_injections` dedupe stay in claude-mem.
- A hook that exits non-zero, times out (3 s) or answers no `additionalContext` silently contributes nothing; a file context never fails a tool call.

## 0.5.0

### Added

- `mem_dumb_search`: claude-mem's one-call dumb search (index → nearby context → selected details) over the worker's `/api/dumb-search`. The worker renders the whole answer, so the tool returns that text unchanged.
- `mem_get_tool_uses`: the original `tool_input` / `tool_response` of tool calls, by id, over `/api/tool-uses/batch`. Rendered text is capped at the worker's own 32 KiB budget with its own shortening note.
- `mem_search` gains claude-mem's `deep` flag, forwarded untouched. The T ids that `mem_get_tool_uses` needs come from that path, and the worker only fills them when `CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED` is set on its side; otherwise it answers "Raw tool search: disabled", which is passed through as-is.

### Notes

- A dumb-search reply carries the worker's own `isError` tag as a field instead of a thrown error: a DSH tool result has no `isError` slot, and throwing would flatten the text into an error message.

## 0.4.1

### Changed

- `mem_search` and `mem_timeline` return the worker's rendered text as-is: the output value is a `content` string, matching claude-mem's own MCP `search` tool, which answers with a table of IDs, dates and titles. The worker never returns structured items on these two endpoints, so the old `items` field was always empty.
- The `mem_timeline` schema no longer claims a field the worker cannot fill.

### Removed

- The `items` field from both tools' output schema. Breaking for a caller that read structured results; the text was always the only real payload.

## 0.4.0

### Added

- `work_state_write` and `work_state_read`: claude-mem's per-project to-do lists and working state, over the worker's HTTP API.
- Re-injection of a project's still-open work state right after DSH compacts a session — the DSH stand-in for claude-mem's `/clear` auto-clear, which needs a command DSH does not have.
- A `workState` setting that governs the two tools and the re-injection together; when it is off, the session-start context says the tools are unavailable.

## 0.3.0

### Added

- A configuration page inside DSH, on the plugin's own row: worker address with a connection test, launcher path, worker auto-start, the two capture switches, and the observed-tool filter.
- A plugin icon, declared through the package manifest.
- Health read from the worker's own `/api/health`, answered through a host route so the page works where the desktop renderer's origin is refused by the worker.
- `hookPath` and `autoStartWorker` settings.

### Changed

- The loader row is now `dsh-claude-mem`; existing profiles must rename the row to keep their configuration.
- Tool observation and turn summaries default to on, matching claude-mem. Turn them off from the page.
- The worker address is discovered instead of assumed: explicit setting, then `DSH_MEM_BASE_URL`, then the port the running worker publishes in `~/.claude-mem/worker.pid`, then 37777.

### Removed

- The `injectContext` setting. Session registration, prompt capture and session-start context always follow claude-mem, which exposes no switch for them either.

## 0.2.0

### Changed

- Rebranded the fork as `@liuhuoz/dsh-claude-mem`; upstream remains credited as the original author.
- Rewrote the README for this fork and added a Chinese version.
