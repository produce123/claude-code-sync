# README.claude.md — Claude Code 自动配置指引

> 本文件是**写给 Claude Code（AI 助手）看的执行指南**，不是给人类读者的营销文档。
> 人类用户请读 [README.md](README.md)。

## 使用场景

用户把本仓库（`claude-code-sync`）复制到本机后，对你说（Claude Code）：

> "配置这个插件" / "安装 /同步" / "按 README.claude.md 自动配置"

此时请按本文档逐步执行，把插件以 **user 作用域** 安装到本机 Claude Code，使 `/同步` 与 `/sync` 在所有项目可用。

---

## 执行目标

- 本仓库作为一个 **本地 marketplace + plugin** 注册到本机 Claude Code（user 作用域）。
- `/同步`（别名 `/sync`）出现在所有项目的斜杠命令列表里。
- `$CLAUDE_PLUGIN_ROOT` 正确指向安装后的插件目录。

---

## 前置检查（先做，不要跳过）

1. 确认本仓库是当前工作目录，且存在：
   - `.claude-plugin/plugin.json`
   - `.claude-plugin/marketplace.json`
   - `commands/sync.md`、`commands/同步.md`
   - `scripts/transcript-dump.mjs`、`scripts/tag-session.mjs`、`scripts/classify-session.mjs`、`scripts/on-session-end.mjs`
   - `hooks/hooks.json`（SessionEnd 钩子：会话结束自动按内容打标签）
2. 检查 `.claude-plugin/marketplace.json` 里插件 `source`：
   - **已发布的仓库**：`"source": "https://github.com/produce123/claude-code-sync.git"`，用户可直接经 GitHub marketplace 安装。
   - **本地开发副本**：若用户要纯本地安装（改源码 / 断网），把 `source` 临时改回 `"./."`，装完可改回。
3. 记录本仓库的**绝对路径**（Windows 用正斜杠，如 `C:/Users/xxx/claude-code-sync`）。

---

## 执行步骤

### 第 1 步：校验清单

```bash
claude plugin validate .
```

预期输出 `✔ Validation passed`。失败则停在原地，把报错展示给用户，不要继续安装。

### 第 2 步：注册本地 marketplace（user 作用域）

```bash
claude plugin marketplace add "<本仓库绝对路径>" --scope user
```

预期输出 `✔ Successfully added marketplace: claude-code-sync`。

### 第 3 步：安装插件（user 作用域）

```bash
claude plugin install claude-code-sync@claude-code-sync --scope user -y
```

预期输出 `✔ Successfully installed plugin: claude-code-sync@claude-code-sync (scope: user)`。

### 第 4 步：验证

```bash
claude plugin list          # 应见 claude-code-sync@claude-code-sync，Status: enabled
claude plugin details "claude-code-sync@claude-code-sync"
```

`details` 输出中应能看到 **sync / 同步** 两个命令组件。

### 第 5 步：告知用户

- 新命令在**下一个新会话**生效（当前会话启动时插件可能尚未注册）。
- 本地安装是**复制到缓存**（`~/.claude/plugins/cache/`）；以后改了仓库源码，需重装刷新（见下）。

---

## 改动后的刷新流程

本地插件安装是快照复制，仓库改动不会自动同步到已装插件。修改过 `commands/` 或 `scripts/` 后执行：

```bash
claude plugin uninstall claude-code-sync@claude-code-sync -s user -y
claude plugin install claude-code-sync@claude-code-sync -s user -y
```

可用 `diff -r` 对比仓库与缓存目录确认同步一致：

```bash
diff -r "<本仓库绝对路径>/scripts" "$HOME/.claude/plugins/cache/claude-code-sync/claude-code-sync/0.3.0/scripts"
```

---

## 可选：配置进多项目工作台（工作站模式）

**v0.3 起默认无需配置**：插件的 SessionEnd 钩子（`hooks/hooks.json`）会在会话结束时按内容自动识别所属子项目并打标签（`scripts/classify-session.mjs` 路径证据 + 提及证据，闲聊归根）。若用户希望对「进入 / 退出」表达明确意图（手动标签优先、不被自动分类覆盖），可修改**工作台根目录的 `.claude/CLAUDE.md`**，在「进入 / 退出项目」一节加入：

```markdown
用户说"进入 <项目>"时，同时执行：
node "<本仓库绝对路径>/scripts/tag-session.mjs" --set <项目名>

用户说"回到工作台 / 退出项目"时，执行：
node "<本仓库绝对路径>/scripts/tag-session.mjs" --clear
```

（`--clear` 清除手动标签，交还会话结束时的自动分类判定。）

并说明 `/同步` 已由本插件提供（见该工作台根 CLAUDE.md 的「会话同步」说明）。

> 注意：老项目若自带旧版 `/同步`（`.claude/commands/同步.md`），**删除旧命令**，避免与插件命令重复/冲突。

---

## 约束（必须遵守）

- 全程只操作：本仓库文件、`~/.claude/settings.json`、`~/.claude/plugins/`（插件注册与缓存）。
- **绝不**写入 / 修改 / 删除 `~/.claude/projects/` 下任何 `.jsonl` 会话存档。
- **绝不**改动 `~/.happy/` 下任何文件（sessions.json、密钥、日志等）。
- 唯一允许写入的存档以外文件：`~/.claude/sync-tags.json`（工具自有标签库，仅在打标签时写入）。
- 不要向用户展示 `~/.happy/` 中的加密密钥或敏感元数据。

---

## 排错速查

| 现象 | 原因 | 处理 |
|------|------|------|
| `validate` 失败 | 清单 JSON 语法 / 字段错误 | 修复后重跑第 1 步 |
| `install` 报错 EEXIST / 已安装 | 之前装过 | 先 `uninstall -y` 再 install |
| 新会话里 `/` 列表没有 `/同步` | 插件未生效 / 缓存过期 | 确认 `plugin list` 已 enabled；重装刷新；确认是**新会话** |
| 命令行无法运行脚本 | 脚本路径用了反斜杠 | 用正斜杠 `C:/Users/...` |
