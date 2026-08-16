# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

**claude-code-sync** —— Claude Code 多端会话同步工具。把历史会话记录（happy 托管 / VSCode 扩展 / 终端 CLI）无缝续接到当前对话，支持跨端继承。

形态：**command 项目**（不是 skill / MCP）。通过 `/同步` 与 `/sync` 两个斜杠命令驱动，核心是一个只读的 Node 脚本。

## 常用命令

```bash
# 列出当前项目所有会话（只列标题，不读正文）
node scripts/transcript-dump.mjs --list

# 列出指定项目目录的会话
node scripts/transcript-dump.mjs --list --project C:\Users\alice\Desktop\Inkos

# 读取某会话元信息
node scripts/transcript-dump.mjs <sessionId> --meta

# 压缩读取最近 N 条
node scripts/transcript-dump.mjs <sessionId> --last 40

# 截断读取到约 N 字符
node scripts/transcript-dump.mjs <sessionId> --max-chars 20000
```

## 架构说明

- **commands/同步.md、commands/sync.md** —— 斜杠命令入口（中英双语同名），定义交互流程：先列标题 → 等用户选 → 压缩读取 → 无缝续接。
- **scripts/transcript-dump.mjs** —— 核心工具。只读解析 `~/.claude/projects/<sanitized-cwd>/<sessionId>.jsonl`，提取用户/助手消息为 markdown 摘要。
- **sanitized-cwd 规则**：全小写、非字母数字字符替换为 `-`（如 `C:\Users\alice\Desktop\Inkos` → `c--users-alice-desktop-inkos`）。
- **会话来源端**：按 jsonl 里 `entrypoint` 字段判定 —— `claude-vscode`=VSCode、`remote_mobile`/`mobile`/`cli`/`remote_cli`=happy、其他=other。

## 硬性约束

- **全程只读**：绝不写入/修改/删除 `~/.claude/projects/` 下任何 jsonl，也绝不改动 `~/.happy/` 下任何文件（sessions.json、密钥、日志等）。
- **token 意识**：`--list` 阶段不读会话正文；读取阶段默认截断（`--last`/`--max-chars`）。
- 续接是"当前会话获得历史认知"，不是修改原存档；不透露 happy 存档中的加密密钥或敏感元数据。

## 发布计划（待用户验货后执行）

- 打包为 Claude Code 插件（`.claude-plugin/plugin.json` + `marketplace.json`）发布到 GitHub。
- v1 = 本机会话继承；v2 = 跨机器/远端同步（happy 托管拉取）。
