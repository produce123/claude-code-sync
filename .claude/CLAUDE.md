# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

**claude-code-sync** —— Claude Code 多端会话同步工具。把历史会话记录（happy 托管 / VSCode 扩展 / 终端 CLI）无缝续接到当前对话，支持跨端继承。

形态：**command 项目**（不是 skill / MCP）。通过 `/同步` 与 `/sync` 两个斜杠命令驱动，核心是一个只读的 Node 脚本。

## 若被复制到新机器（自动配置入口）

本仓库被用户复制到新机器打开、且用户要求"配置/安装这个插件"时：**按 `README.claude.md` 执行自动配置**（校验 → 注册 marketplace → 安装 → 验证）。人类用户读 `README.md`。

## 常用命令

```bash
# 列出当前项目所有会话（只列标题，不读正文）
node scripts/transcript-dump.mjs --list

# 列出指定项目目录的会话
node scripts/transcript-dump.mjs --list --project C:\Users\alice\Desktop\Inkos

# 按项目标签列出会话（工作站模式，会话按"进入项目"打的标签归档）
node scripts/transcript-dump.mjs --list --tag <项目名>

# 手动给当前会话打项目标签（manual=true，优先于自动分类）/ 自动分类单会话 / 全量重排
node scripts/tag-session.mjs --set <项目名>
node scripts/tag-session.mjs --auto [--session <ID>] [--file <jsonl>]
node scripts/tag-session.mjs --retag [--dry-run]
# 列出已打标签的项目 / 列出全部标签
node scripts/tag-session.mjs --projects
node scripts/tag-session.mjs --list

# 单会话按内容分类（返回项目名或 root）
node scripts/classify-session.mjs <jsonl路径> --root <工作区根>

# 读取某会话元信息（读会话会自动按标签定位存档，无需 --project）
node scripts/transcript-dump.mjs <sessionId> --meta

# 压缩读取最近 N 条
node scripts/transcript-dump.mjs <sessionId> --last 40

# 截断读取到约 N 字符
node scripts/transcript-dump.mjs <sessionId> --max-chars 20000
```

## 架构说明

- **commands/同步.md、commands/sync.md** —— 斜杠命令入口（中英双语同名），定义交互流程：先问作用域 → 列标题 → 等用户选 → 压缩读取 → 无缝续接。
- **scripts/transcript-dump.mjs** —— 核心工具。只读解析 `~/.claude/projects/<sanitized-cwd>/<sessionId>.jsonl`，提取用户/助手消息为 markdown 摘要。支持 `--list --tag <项目名>` 按标签列出，读会话时自动按标签定位存档。
- **scripts/tag-session.mjs** —— 项目标签管理。工作站模式下所有会话混存于根存档，靠标签区分归属；标签存 `~/.claude/sync-tags.json`（工具自有数据，唯一可写文件）。`--set` 写手动标签（manual=true），`--auto` 按内容自动分类打标签，`--retag` 全量重排根存档（跳过手动标签）。
- **scripts/classify-session.mjs** —— 会话内容分类器。按「路径证据（权重 2）+ 用户提及（权重 1）」识别会话主要作用于哪个子项目；子项目自动发现（工作区根下带 `.claude/CLAUDE.md` 的子目录）；得分 < 2、无证据或最高分并列 → root。
- **scripts/on-session-end.mjs + hooks/hooks.json** —— SessionEnd 钩子：会话结束时自动分类打标签。钩子预算极短且可能提前终止，故只读 stdin（session_id/transcript_path/cwd）后 spawn 分离子进程执行 `tag-session.mjs --auto` 再退出。
- **sanitized-cwd 规则**：全小写、非字母数字字符替换为 `-`（如 `C:\Users\alice\Desktop\Inkos` → `c--users-alice-desktop-inkos`）。
- **会话来源端**：按 jsonl 里 `entrypoint` 字段判定 —— `claude-vscode`=VSCode、`remote_mobile`/`mobile`/`cli`/`remote_cli`=happy、其他=other。
- **项目标签机制**：从工作站根目录启动时，会话全写进 `~/.claude/projects/<sanitized-root>/`；"进入子项目"只是概念切换、物理 cwd 不变，故按 cwd 归档无法区分子项目。**自动分类**：会话结束时由 SessionEnd 钩子按内容识别所属子项目并打标签，闲聊/无关工作归入根项目；**手动标签优先**：说"进入 <项目>"执行 `tag-session.mjs --set`（manual=true），不被自动分类覆盖。`/同步` 据此按项目归档会话。

## 硬性约束

- **全程只读**：绝不写入/修改/删除 `~/.claude/projects/` 下任何 jsonl，也绝不改动 `~/.happy/` 下任何文件（sessions.json、密钥、日志等）。
- **唯一可写文件**：`~/.claude/sync-tags.json` 是本工具自有数据，仅 `tag-session.mjs`（--set/--auto/--retag）写入它；其余文件一律不写。
- **token 意识**：列表阶段不读会话正文；读取阶段默认截断（`--last`/`--max-chars`）。
- 续接是"当前会话获得历史认知"，不是修改原存档；不透露 happy 存档中的加密密钥或敏感元数据。

## 状态与发布计划

- **已发布 GitHub**：`github.com/produce123/claude-code-sync`（public，MIT）。`.claude-plugin/marketplace.json` 的插件 `source` 已是真实仓库 URL，其他用户可直接 `claude plugin marketplace add produce123/claude-code-sync` 安装。本机开发若想用本地目录安装，可临时把 `source` 改回 `"./."`。
- **本机使用**：已注册本机 marketplace 并安装于 user 作用域（`claude plugin marketplace add <本仓库> --scope user` + `claude plugin install claude-code-sync@claude-code-sync --scope user`），`/同步` `/sync` 全项目可用。
- v0.3 = 本机会话继承（自动标签分类 + 手动优先）；v2 = 跨机器/远端同步（happy 托管拉取）。
