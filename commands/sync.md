---
description: Sync happy/VSCode sessions — list titles first, read chosen one compressed (token-efficient). Same as /同步.
argument-hint: [会话ID 或 列表序号]
allowed-tools: Bash(node:${CLAUDE_PLUGIN_ROOT}/scripts/transcript-dump.mjs:*), Bash(node:scripts/transcript-dump.mjs:*)
---

执行「会话同步」流程（与 `/同步` 完全相同）。目标：把历史 Claude Code 会话记录（happy 托管 / VSCode 扩展 / 终端 CLI）拉进当前对话，无缝续接。

## Script path (resolve once, reuse below)

If `$CLAUDE_PLUGIN_ROOT` is set (plugin-installed) → script is `${CLAUDE_PLUGIN_ROOT}/scripts/transcript-dump.mjs`
Otherwise (running inside the repo) → script is `scripts/transcript-dump.mjs`
In the steps below, `<script>` refers to that path.

## Key design (token-efficient)

- **List titles first, read content later**: step 1 outputs only session titles (source + time + size + first-message summary), **reads no session content**. Read only after the user picks a target.
- **Compressed read**: use `--last` (last N messages) or `--max-chars` (character truncation) to keep the most recent context, never read the whole file.

## Flow

1. **List all sessions** (titles only, no content):
   ```
   node <script> --list
   ```
   Output: `会话ID | 来源端 | 时间 | 大小 | 标题`, sorted by time desc.
   - Source markers: `happy` = happy hosted / `vscode` = VSCode extension / `other` = other
   - Supports both cross-end (happy ← → vscode) and same-end (happy ← happy) inheritance.
   - To target another project, add `--project <path>`.

2. **User picks**: session ID (UUID) or a list index number.

3. **Read-only read of the chosen session**:
   - Meta first: `node <script> <会话ID> --meta`
   - Then extract: `node <script> <会话ID> --last 40` or `--max-chars 20000`
   - Keep most recent context; do not read the whole file. Only batch `--last 200` if the user explicitly asks.

4. **Seamless continuation**: confirm "已同步会话 <会话ID>（来源：happy/vscode，共 N 条消息）", summarize prior progress and project state, and continue in a "picking up where we left off" tone.

## Hard constraints

- **Read-only throughout**: never write/modify/delete any jsonl under `~/.claude/projects/`, and never touch anything under `~/.happy/` (sessions.json, keys, logs). These are happy's source files.
- No persistence: the result is "this conversation gains full historical context", not a modification of the original archive.
- Never expose encrypted keys or sensitive metadata from happy archives.
- **Token awareness**: never read session content during `--list` unless asked; default to truncation when reading.
