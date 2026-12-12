# dsh-claude-mem

<p align="center"><img src="icon.png" width="96" alt="dsh-claude-mem"></p>

The full [claude-mem](https://github.com/thedotmack/claude-mem) cross-session memory surface for [DeepSeek Harness](https://github.com/deepseek-ai): context injection at session start, plus the memory tools, file context, subagent archiving, failure observations and post-compaction re-injection that the official DSH adapter does not cover.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.1--rc.2-4D6BFE)](https://github.com/deepseek-ai)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520.12-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![claude-mem](https://img.shields.io/badge/claude--mem-%E2%89%A515.17-6E56CF)](https://github.com/thedotmack/claude-mem)

English · [中文](README.md)

> Forked from [Bleed00/dsh-claude-mem](https://github.com/Bleed00/dsh-claude-mem): on top of its DSH integration, memory search and manual save, this fork adds more claude-mem interfaces — `mem_get_tool_uses`, `mem_dumb_search`, `mem_smart_search` / `mem_smart_outline` / `mem_smart_unfold`, `mem_corpus_*`, `work_state_*` — plus file context, subagent archiving, failure observations and post-compaction re-injection.

## Requirements

- DSH ≥ 0.2.1-rc.2
- [claude-mem](https://github.com/thedotmack/claude-mem) ≥ 15.17.0 (verified on 15.17.0 and 16.0.2), with `claude-mem` on `PATH`. The worker is started for you.

## What's new

- **Rules** (v1.5.2): everything claude-mem learns about how you want agents to work in one place — browse, search, create, edit, turn on or off, approve or ignore, merge duplicates into one, and inject them at session start when you want them.
- **Whitelists item manager** (v1.4.0): the observed-tool and file-context white lists are pills that you can remove one at a time; the field adds entries, an empty one uses the default list.
- **Read-only memory mode** (v1.3.0): a session reads memory but writes none of it back; pick where the control sits in the settings, or use `/mem-readonly`.

## Install

Install into the profile you actually run (DSH ships `desktop` and `web`):

```sh
dsh plugin --profile desktop add @liuhuoz/dsh-claude-mem
# for the web app:
dsh plugin --profile web add @liuhuoz/dsh-claude-mem
```

The same package can be installed straight from the repository, which tracks `main`:

```sh
dsh plugin --profile desktop add github:liuhuoz/dsh-claude-mem
```

To follow the `dev` branch, where unreleased work lands first:

```sh
dsh plugin --profile desktop add github:liuhuoz/dsh-claude-mem#dev
```

`dev` integrates changes before they are released, so it may move at any time; use the npm install or `main` above for a stable version.

If `dsh` is not on `PATH`:

```sh
npx -y @deepseek-ai/dsh plugin --profile desktop add @liuhuoz/dsh-claude-mem
```

## Panel

The entry is off by default: turning on **Sidebar entry** in the settings puts a dsh-claude-mem icon and entry in the left rail.

| Tab | What it shows |
|---|---|
| Overview | Worker status, the five totals, token savings and the most recent observations. |
| Distribution | Daily stacked bars, a twelve-week heatmap, composition rings and the project ranking, filterable by type or project. |
| Sessions | The newest context injection plus the sessions that produced summaries. |
| Rules | The rules claude-mem learned: approved, suggested and ignored — search, create, edit, turn on or off, approve or ignore, merge several into one, and a preview of the generated `MY-RULES.md`. |
| Settings | The configuration below. |

<table>
  <tr>
    <td><img src="docs/screenshots/overview.png" width="256" alt="Overview"></td>
    <td><img src="docs/screenshots/trend.png" width="256" alt="Distribution"></td>
    <td><img src="docs/screenshots/sessions.png" width="256" alt="Sessions"></td>
  </tr>
  <tr>
    <td align="center"><sub>Overview</sub></td>
    <td align="center"><sub>Distribution</sub></td>
    <td align="center"><sub>Sessions</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/rules.png" width="256" alt="Rules"></td>
    <td><img src="docs/screenshots/settings.png" width="256" alt="Settings"></td>
    <td></td>
  </tr>
  <tr>
    <td align="center"><sub>Rules</sub></td>
    <td align="center"><sub>Settings</sub></td>
    <td></td>
  </tr>
</table>

## Settings

Everything lives in the plugin's own page: **Plugins → dsh-claude-mem → Configure**. The quick settings card on the Plugins page repeats three of them — the worker address with its test, the worker auto-start and the sidebar entry — and opens the full page from there.

| Setting | What it controls |
|---|---|
| Worker address | Address of the memory service. Empty uses the address claude-mem publishes at startup; **Test connection** probes the service with it. |
| Executable | The `claude-mem` command used to record observations. Empty uses `claude-mem` on `PATH`. |
| Start the worker when it is not running | Starts a worker when none is running. |
| Record tool calls as memory | Tool results are kept as searchable memories. |
| Write a session summary when a turn ends | claude-mem summarizes the turn each time a turn ends. |
| Keep to-do lists and work state across sessions | Keeps to-do lists and work progress the next session picks up. Turning it off only removes that ability; the rest of memory is unaffected. |
| Inject the rules file at session start | Prepends the rules claude-mem approved (`MY-RULES.md`) to each session's initial memory block. Off by default, and also switchable at the top of the Rules tab. |
| Bring memory into file reads | Adds what memory already knows about the file you read. |
| Refuse full reads of large files memory already covers | A large file memory already covers is no longer read whole; read it in slices. Off by default; a file the user names in the prompt always passes. |
| File delegated runs under the session that started them | Work done by a delegated run is recorded under the session that started it, and archived when the run ends. |
| Read code structurally through claude-mem | Adds `mem_smart_search` / `mem_smart_outline` / `mem_smart_unfold`: a file outline and single-symbol source instead of whole files. The model calls them when it wants structure; scoped to the working directory. |
| Knowledge corpora | Adds the six `mem_corpus_*` tools: topic-scoped slices of memory you can ask questions about. |
| Sidebar entry | Puts the panel behind a left-rail icon. With it off, **Plugins → dsh-claude-mem → Configure** still opens it (see Panel above). |
| In-session control position | Where the read-only control appears inside a session: the composer tool row, the session header, the row under the composer, or Off (none of the three). Takes effect after saving. |
| Show the control on the New Session page | Whether the control appears beside the New Session dropdowns. |
| Observed tools | Only used while “Record tool calls as memory” is on. Each entry is a pill you remove on its own; the field adds entries, and an empty field means the built-in default list (advanced). |
| File-context tools | Only used while “Bring memory into file reads” is on. Each entry is a pill you remove on its own; the default is `read`. `ops_bash` / `pwsh` are scanned for files and must be added explicitly; `grep` / `glob` are not supported yet. |
