# claude-code-sync

Claude Code 多端会话同步工具 —— 把历史会话记录（happy 托管 / VSCode 扩展 / 终端 CLI）无缝续接到当前对话，支持跨端继承。

**形态**：command 项目（`.claude/commands/` 斜杠命令 + 只读 Node 脚本），不是 skill，不是 MCP。

## 功能

- `/同步`（中文）与 `/sync`（英文）两个斜杠命令，效果完全相同
- 列出某项目的全部历史会话：`会话ID | 来源端 | 时间 | 大小 | 首条消息`
- 选择后**只读**提取对话内容，压缩继承最近上下文
- 省 token 设计：先列标题 → 等用户选 → 才读正文（`--last` / `--max-chars` 截断）
- 全程只读，绝不修改任何原始存档

## 安装

**已准备好插件打包结构**（`.claude-plugin/plugin.json` + `.claude-plugin/marketplace.json`），尚未发布 GitHub，`marketplace.json` 里的 `source` 是待填的仓库地址占位。发布后：

```bash
/plugin marketplace add produce/claude-code-sync
/plugin install claude-code-sync@claude-code-sync
```

**本地直接使用（无需安装）**：从任意项目根目录运行脚本：

```bash
node <claude-code-sync路径>/scripts/transcript-dump.mjs --list
```

命令文件（`commands/`）在插件安装态用 `${CLAUDE_PLUGIN_ROOT}/scripts/transcript-dump.mjs` 定位脚本，仓库内直接使用时自动回退到 `scripts/transcript-dump.mjs`。

## 用法

```bash
# 列出当前项目所有会话（只列标题，不读正文）
node scripts/transcript-dump.mjs --list

# 列出指定项目目录的会话
node scripts/transcript-dump.mjs --list --project C:\Users\alice\Desktop\Inkos

# 读取某会话元信息（消息数 / 时间 / 大小）
node scripts/transcript-dump.mjs <sessionId> --meta

# 压缩读取最近 40 条
node scripts/transcript-dump.mjs <sessionId> --last 40

# 截断读取到约 2 万字符
node scripts/transcript-dump.mjs <sessionId> --max-chars 20000
```

## 结构

```
claude-code-sync/
├─ .claude-plugin/
│  ├─ plugin.json       ← 插件清单（manifest）
│  └─ marketplace.json  ← 插件市场清单（发布 GitHub 用）
├─ commands/
│  ├─ 同步.md        ← /同步 命令入口（交互流程，中文别名）
│  └─ sync.md        ← /sync 命令入口（英文主命令）
├─ scripts/
│  └─ transcript-dump.mjs   ← 核心工具（只读解析会话存档）
└─ .claude/
   └─ CLAUDE.md      ← 项目提示词
```

## 原理

Claude Code 把每个项目的会话以 `jsonl` 追加存储于 `~/.claude/projects/<sanitized-cwd>/`。`transcript-dump.mjs` 按当前工作目录（或 `--project` 指定）解析该目录，提取用户/助手消息。来源端按 `entrypoint` 字段判定：`claude-vscode`=VSCode、`remote_mobile`/`mobile`/`cli`/`remote_cli`=happy。

sanitized 规则：全小写、非字母数字替换为 `-`（例：`C:\Users\alice\Desktop\Inkos` → `c--users-alice-desktop-inkos`）。

## 路线图

- **v1（当前）**：本机会话继承 —— 读取本机 `~/.claude/projects/` 缓存，跨端（happy/VSCode/CLI）与同端继承
- **v2（规划）**：跨机器/远端同步 —— 从 happy 托管拉取远端会话，需网络服务
- 待用户验货后：打包为 Claude Code 插件（`marketplace.json`）发布到 GitHub

## 硬性约束

- **全程只读**：绝不写入/修改/删除 `~/.claude/projects/` 下任何 jsonl，也绝不改动 `~/.happy/` 下任何文件（sessions.json、密钥、日志等）
- 续接是"当前会话获得历史认知"，不是修改原存档；不透露 happy 存档中的加密密钥或敏感元数据
