#!/usr/bin/env node
/**
 * transcript-dump.mjs — 只读解析 Claude Code 会话存档，输出可续接的对话摘要。
 *
 * 用途：/同步 /sync 命令的核心工具。从 ~/.claude/projects/<sanitized-cwd>/<sessionId>.jsonl
 * 提取用户/助手消息序列，输出为 markdown 摘要。绝不写入/修改任何原文件。
 *
 * 用法：
 *   node transcript-dump.mjs --list                      # 列出当前项目下所有会话（带项目标签）
 *   node transcript-dump.mjs --list --project <路径>      # 列出指定项目目录的会话
 *   node transcript-dump.mjs --list --tag <项目名>        # 按项目标签列出会话（跨存档目录）
 *   node transcript-dump.mjs <sessionId>                 # 完整摘要（自动按标签解析存档位置）
 *   node transcript-dump.mjs <sessionId> --meta          # 只显示会话元信息
 *   node transcript-dump.mjs <sessionId> --last 30       # 只看最后 N 条
 *   node transcript-dump.mjs <sessionId> --max-chars 20000  # 截断到约 N 字符
 *   node transcript-dump.mjs <sessionId> --project <路径> # 从指定项目目录读取
 *
 * 只读：脚本仅调用 fs.readFile / fs.readdir / fs.stat，不写任何文件。
 * 项目标签来自 ~/.claude/sync-tags.json（tag-session.mjs 维护，此处只读解析）。
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join, basename } from "node:path";
import { homedir } from "node:os";

/**
 * Claude Code 会把会话存档放在 ~/.claude/projects/<sanitized-cwd>/ 下。
 * sanitized 规则：全小写，非字母数字字符（: \ / 等）全部替换为 "-"。
 * 例：C:\Users\alice\Desktop\Inkos → c--users-alice-desktop-inkos
 */
export function sanitizeCwd(cwd) {
  return cwd.toLowerCase().replace(/[^a-z0-9]/g, "-");
}

/** 解析会话目录。优先级：--project <路径> > 当前工作目录。 */
export function resolveProjectDir(projectArg) {
  const target = projectArg || process.cwd();
  return join(homedir(), ".claude", "projects", sanitizeCwd(target));
}

/** 项目标签库：~/.claude/sync-tags.json（工具自身数据，此处只读解析） */
function tagsPath() {
  return join(homedir(), ".claude", "sync-tags.json");
}

async function loadTags() {
  try {
    return JSON.parse(await readFile(tagsPath(), "utf-8"));
  } catch {
    return {};
  }
}

function textOf(message) {
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (block.type === "text") return block.text ?? "";
      if (block.type === "tool_use") {
        const input = block.input ? JSON.stringify(block.input).slice(0, 120) : "";
        return `\n[工具调用: ${block.name} ${input}]`;
      }
      if (block.type === "tool_result") return "";
      return "";
    })
    .join("\n");
}

function isRealUserMessage(entry) {
  return (
    entry.type === "user" &&
    entry.message?.role === "user" &&
    entry.origin?.kind === "human" &&
    !entry.isSidechain
  );
}

// 列表标题用的宽松判定：只要是用户发起的消息即可（含 /init 等命令消息）
function isListTitleCandidate(entry) {
  return entry.type === "user" && entry.message?.role === "user" && !entry.isSidechain && entry.message.content != null;
}

// 判断会话来源端：happy 托管 / VSCode 扩展 / 其他（终端 CLI）
function sessionSource(entries) {
  for (const entry of entries) {
    if (entry.entrypoint === "claude-vscode") return "vscode";
    if (entry.entrypoint === "remote_mobile" || entry.entrypoint === "mobile") return "happy";
    if (entry.entrypoint === "cli" || entry.entrypoint === "remote_cli") return "happy";
    if (entry.entrypoint) return "other";
  }
  return "unknown";
}

// 清洗标题：去掉 IDE 自动注入的前缀（<ide_opened_file> 等）和命令标记，保留用户真实意图
function cleanTitle(text) {
  return text
    .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>\s*/g, "")
    .replace(/<command-message>[\s\S]*?<\/command-message>\s*/g, "")
    .replace(/<command-name>[\s\S]*?<\/command-name>\s*/g, "")
    .replace(/<[^>]*>\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function listSessions(projectDir, tagFilter) {
  const tags = await loadTags();
  if (tagFilter) return await listTaggedSessions(tagFilter, tags);

  let files;
  try {
    files = (await readdir(projectDir)).filter((f) => f.endsWith(".jsonl"));
  } catch (err) {
    if (err.code === "ENOENT") {
      console.log(`暂无会话记录：${projectDir} 不存在。`);
      console.log("该目录尚未运行过 Claude Code（或项目路径脱敏后无存档）。工作站模式下所有会话混存在根项目存档，可：");
      console.log("  · --project <路径>  指定存档所在项目（如工作站根目录）");
      console.log("  · --tag <项目名>     按项目标签列出（见 tag-session.mjs）");
      return;
    }
    throw err;
  }
  const rows = [];
  for (const f of files) {
    const sessionId = f.replace(".jsonl", "");
    const st = await stat(join(projectDir, f));
    rows.push({ sessionId, tag: tags[sessionId]?.project || "", size: st.size, mtime: st.mtime });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  await printRows(rows, projectDir);
}

/** 按项目标签列出会话：从标签库取该项目的所有会话，跨存档目录读取标题。 */
async function listTaggedSessions(tagName, tags) {
  const entries = Object.entries(tags).filter(([, t]) => t.project === tagName);
  if (!entries.length) {
    console.log(`项目「${tagName}」暂无已标记会话。进入该项目时打标签后即可同步（tag-session.mjs --set <项目名>）。`);
    return;
  }
  const rows = [];
  for (const [sessionId, t] of entries) {
    const dir = resolveProjectDir(t.dir);
    try {
      const st = await stat(join(dir, `${sessionId}.jsonl`));
      rows.push({ sessionId, tag: t.project, size: st.size, mtime: st.mtime, projectDir: dir });
    } catch {
      rows.push({ sessionId, tag: t.project, size: 0, mtime: new Date(0), projectDir: dir, missing: true });
    }
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  await printRows(rows, null);
}

async function printRows(rows, defaultProjectDir) {
  for (const r of rows) {
    if (r.missing) {
      console.log(`${r.sessionId}\t[${r.tag}]\t?\t?\t?KB\t(存档文件缺失)`);
      continue;
    }
    const dir = r.projectDir || defaultProjectDir;
    const { source, label } = await firstUserPrompt(dir, r.sessionId);
    const tag = r.tag ? `[${r.tag}]` : "[根]";
    console.log(`${r.sessionId}\t${tag}\t${source}\t${r.mtime.toISOString().slice(0, 16)}\t${(r.size / 1024).toFixed(0)}KB\t${label}`);
  }
}

async function firstUserPrompt(projectDir, sessionId) {
  try {
    const file = join(projectDir, `${sessionId}.jsonl`);
    const raw = await readFile(file, "utf-8");
    const entries = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch {}
    }
    const source = sessionSource(entries);
    for (const entry of entries) {
      if (isListTitleCandidate(entry)) {
        const t = cleanTitle(textOf(entry.message));
        return { source, label: (t || "(无文字消息)").slice(0, 50) };
      }
    }
    return { source, label: "(空)" };
  } catch {}
  return { source: "unknown", label: "(空)" };
}

async function parseMessages(projectDir, sessionId, maxChars, lastN) {
  const file = join(projectDir, `${sessionId}.jsonl`);
  const lines = (await readFile(file, "utf-8")).split("\n");
  const msgs = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type === "queue-operation" || entry.type === "file-history-snapshot") continue;
    if (entry.type === "user" && isRealUserMessage(entry)) {
      msgs.push({ role: "user", text: textOf(entry.message).trim() });
    } else if (entry.type === "assistant") {
      const t = textOf(entry.message).trim();
      if (t) msgs.push({ role: "assistant", text: t });
    }
  }
  let out = msgs;
  if (lastN) out = out.slice(-lastN);
  return out;
}

async function meta(projectDir, sessionId) {
  const file = join(projectDir, `${sessionId}.jsonl`);
  const raw = await readFile(file, "utf-8");
  let mtime, size = raw.length, userCount = 0, assistantCount = 0;
  const st = await stat(file);
  mtime = st.mtime.toISOString();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.type === "user" && isRealUserMessage(e)) userCount++;
      if (e.type === "assistant") assistantCount++;
    } catch {}
  }
  console.log(JSON.stringify({ sessionId, mtime, size, userCount, assistantCount }, null, 2));
}

function parseArgs(args) {
  const out = { project: undefined, tag: undefined, sessionId: undefined };
  const projectIdx = args.indexOf("--project");
  if (projectIdx > -1) out.project = args[projectIdx + 1];
  const tagIdx = args.indexOf("--tag");
  if (tagIdx > -1) out.tag = args[tagIdx + 1];
  const positional = args.filter((a) => !a.startsWith("--"));
  out.sessionId = positional[0];
  return out;
}

/** 解析会话所在存档目录：目标目录找不到则查标签库，再找不到回退原目录让上层报错。 */
async function resolveSessionDir(projectDir, sessionId) {
  try {
    await stat(join(projectDir, `${sessionId}.jsonl`));
    return projectDir;
  } catch {
    const tags = await loadTags();
    const t = tags[sessionId];
    if (t?.dir) {
      const dir = resolveProjectDir(t.dir);
      try {
        await stat(join(dir, `${sessionId}.jsonl`));
        return dir;
      } catch {}
    }
    return projectDir;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const { project, tag } = parseArgs(args);
  const projectDir = resolveProjectDir(project);

  if (args[0] === "--list") return await listSessions(projectDir, tag);

  const sessionId = args.find((a) => !a.startsWith("--"));
  if (!sessionId) {
    console.error("用法: node transcript-dump.mjs <sessionId> [--max-chars N] [--last N] [--meta] [--project <路径>] [--tag <项目名>] 或 --list");
    process.exit(1);
  }
  // 读取会话时自动解析存档位置：优先 --project，其次标签库（工作站模式下会话可能不在 cwd 存档）
  const actualDir = await resolveSessionDir(projectDir, sessionId);
  const maxCharsIdx = args.indexOf("--max-chars");
  const maxChars = maxCharsIdx > -1 ? parseInt(args[maxCharsIdx + 1], 10) : undefined;
  const lastNIdx = args.indexOf("--last");
  const lastN = lastNIdx > -1 ? parseInt(args[lastNIdx + 1], 10) : undefined;
  if (args.includes("--meta")) return await meta(actualDir, sessionId);

  const msgs = await parseMessages(actualDir, sessionId, maxChars, lastN);
  let total = 0;
  for (const m of msgs) {
    const body = m.text.slice(0, maxChars ? maxChars - total : undefined);
    console.log(`\n## ${m.role === "user" ? "用户" : "助手"}\n\n${body || "(空)"}`);
    total += body.length;
    if (maxChars && total >= maxChars) {
      console.log(`\n…（已按 ${maxChars} 字符截断）`);
      break;
    }
  }
}

await main();
