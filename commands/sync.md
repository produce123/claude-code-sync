---
description: Sync sessions by project tag (sub-projects / workspace root) — list titles first, read chosen one compressed. Same as /同步.
argument-hint: [会话ID 或 列表序号]
allowed-tools: Bash(node:${CLAUDE_PLUGIN_ROOT}/scripts/transcript-dump.mjs:*), Bash(node:scripts/transcript-dump.mjs:*), Bash(node:${CLAUDE_PLUGIN_ROOT}/scripts/tag-session.mjs:*), Bash(node:scripts/tag-session.mjs:*)
---

Execute the session-sync flow (identical to /同步). Goal: pull historical Claude Code sessions (happy hosted / VSCode extension / terminal CLI) into the current conversation and continue seamlessly.

## Script paths (resolve once, reuse below)

If `$CLAUDE_PLUGIN_ROOT` is set (plugin-installed) → scripts are `${CLAUDE_PLUGIN_ROOT}/scripts/transcript-dump.mjs` and `${CLAUDE_PLUGIN_ROOT}/scripts/tag-session.mjs`
Otherwise (running inside the repo) → scripts are `scripts/transcript-dump.mjs` and `scripts/tag-session.mjs`
In the steps below, `<script>` refers to the transcript-dump path; `<tag-script>` to the tag-session path.

## Project-tag mechanism (important — why it works this way)

When Claude Code is launched from the workstation root, **every session is written into the root project's archive** (`~/.claude/projects/<sanitized-root>/`). "Entering a sub-project" is only a conceptual switch; the physical cwd never changes, so cwd-based archiving can't tell which sub-project a session belongs to.

Solution: **tag-based archiving**, with two coexisting tag sources. `/sync` groups sessions by tag:

- **Auto-classified (default)**: when a session ends, the SessionEnd hook (`hooks/hooks.json` → `scripts/on-session-end.mjs` → `scripts/tag-session.mjs --auto`) inspects the session content to detect "which sub-project it mainly works on" (path evidence weight 2, name-mention weight 1 — see `scripts/classify-session.mjs`) and tags it automatically. Only chit-chat or work touching no sub-project falls back to the root tag.
- **Manual (takes precedence)**: saying "enter <project>" still runs `tag-session.mjs --set <name>`, marking `manual: true`, which is **never overwritten by auto-classification** (explicit user intent wins).

Grouping rules:

- Tagged sessions → belong to their sub-project
- Untagged (auto-classified as root) → belong to "workspace root"

The tag store is the tool's **own data** (`~/.claude/sync-tags.json`), fully separate from the read-only session archives. To re-classify history use `tag-session.mjs --retag [--dry-run]` (rescan all sessions in the root archive, skipping manual tags).

## Scope

`/sync` by default looks at the archive of the **current working directory's project**; but in workstation mode the real target is often not the physical cwd but the conceptually-entered sub-project — so step 1 asks for the scope.

## Key design (token-efficient)

- **Ask scope first, list titles second, read content last**: step 1 only asks which project; step 2 outputs only session titles (tag + source + time + size + first-message summary), **reads no session content**. Read only after the user picks a target.
- **Compressed read**: use `--last` (last N messages) or `--max-chars` (character truncation) to keep the most recent context, never read the whole file.

## Flow

1. **Ask scope** (which project to sync):
   ```
   node <tag-script> --projects
   ```
   Lists tagged sub-projects (tags are maintained by the session-end auto-classifier plus manual "enter project" tags).
   Present the selectable scopes:
   - Each sub-project (`snake-game` / `Inkos` / `claude-code-sync` …, from the tag store)
   - "Workspace root" = all sessions (including untagged / auto-rooted old ones)
   Ask which one. If the tag store is empty, skip the prompt and go straight to step 2 listing the current project's archive.

2. **List session titles** (titles only, no content):
   - Sub-project chosen → `node <script> --list --tag <name>`
   - Root chosen → `node <script> --list` (defaults to cwd archive; that's the root in workstation mode) or `--project <path>`
   Output: `会话ID | 标签 | 来源端 | 时间 | 大小 | 标题`, sorted by last-message time desc.
   - **Always show the source marker**: `vscode` = VSCode extension / `happy` = happy hosted / `cli` = local terminal CLI / `other` = other.
   - **Time**: the script outputs the **last message's timestamp, already converted to local timezone** (auto-detected from the system, not UTC). Present it as-is; don't truncate or reorder columns.
   - **Present verbatim**: show the full columns (session ID / tag / source / time / size / title) to the user before asking them to pick — never drop the source column or rewrap into an incomplete list.
   - Supports both cross-end (happy ← → vscode) and same-end inheritance.

3. **User picks**: a session ID (UUID) or a list index number.

4. **Read-only read of the chosen session**:
   - Meta first: `node <script> <会话ID> --meta`
   - Then extract: `node <script> <会话ID> --last 40` or `--max-chars 20000`
   - **Archive auto-resolved**: the script looks up the tag store to locate the session's archive — no manual `--project` needed.
   - Keep most recent context; do not read the whole file. Only batch `--last 200` if the user explicitly asks.

5. **Seamless continuation**: confirm "已同步会话 <会话ID>（来源：happy/vscode/cli，属于 <项目>，共 N 条消息）", summarize prior progress and project state, and continue in a "picking up where we left off" tone. Verify project file state with tools if needed.

## Hard constraints

- **Read-only rule unchanged**: never write/modify/delete any jsonl under `~/.claude/projects/`, and never touch anything under `~/.happy/` (sessions.json, keys, logs).
- **Tag-store exception**: `~/.claude/sync-tags.json` is the tool's **own data**; only `tag-session.mjs --set` / `--auto` / `--retag` write it (the SessionEnd auto-classifier goes through `--auto`, same script). Apart from that, this command persists nothing.
- The result is "this conversation gains full historical context", not a modification of the original archive.
- Never expose encrypted keys or sensitive metadata from happy archives.
- **Token awareness**: never read session content during listing unless asked; default to truncation when reading.
