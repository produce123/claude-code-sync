#!/usr/bin/env node
/**
 * transcript-dump.mjs — 只读解析 Claude Code 会话存档，输出可续接的对话摘要。
 *
 * 用途：/同步 /sync 命令的核心工具。从 ~/.claude/projects/<sanitized-cwd>/<sessionId>.jsonl
 * 提取用户/助手消息序列，输出为 markdown 摘要。绝不写入/修改任何原文件。
 *
 * 用法：
 *   node transcript-dump.mjs --list                      # 列出当前项目下所有会话
 *   node transcript-dump.mjs --list --project <路径>      # 列出指定项目目录的会话
 *   node transcript-dump.mjs <sessionId>                 # 完整摘要
 *   node transcript-dump.mjs <sessionId> --meta          # 只显示会话元信息
 *   node transcript-dump.mjs <sessionId> --last 30       # 只看最后 N 条
 *   node transcript-dump.mjs <sessionId> --max-chars 20000  # 截断到约 N 字符
 *   node transcript-dump.mjs <sessionId> --project <路径> # 从指定项目目录读取
 *
 * 只读：脚本仅调用 fs.readFile / fs.readdir / fs.stat，不写任何文件。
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

async function listSessions(projectDir) {
  const files = (await readdir(projectDir)).filter((f) => f.endsWith(".jsonl"));
  const rows = [];
  for (const f of files) {
    const sessionId = f.replace(".jsonl", "");
    const st = await stat(join(projectDir, f));
    rows.push({ sessionId, size: st.size, mtime: st.mtime });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  for (const r of rows) {
    const { source, label } = await firstUserPrompt(projectDir, r.sessionId);
    console.log(`${r.sessionId}\t${source}\t${r.mtime.toISOString().slice(0, 16)}\t${(r.size / 1024).toFixed(0)}KB\t${label}`);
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
  const out = { project: undefined, sessionId: undefined };
  const projectIdx = args.indexOf("--project");
  if (projectIdx > -1) out.project = args[projectIdx + 1];
  const positional = args.filter((a) => !a.startsWith("--"));
  out.sessionId = positional[0];
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const { project } = parseArgs(args);
  const projectDir = resolveProjectDir(project);

  if (args[0] === "--list") return await listSessions(projectDir);

  const sessionId = args.find((a) => !a.startsWith("--"));
  if (!sessionId) {
    console.error("用法: node transcript-dump.mjs <sessionId> [--max-chars N] [--last N] [--meta] [--project <路径>] 或 --list");
    process.exit(1);
  }
  const maxCharsIdx = args.indexOf("--max-chars");
  const maxChars = maxCharsIdx > -1 ? parseInt(args[maxCharsIdx + 1], 10) : undefined;
  const lastNIdx = args.indexOf("--last");
  const lastN = lastNIdx > -1 ? parseInt(args[lastNIdx + 1], 10) : undefined;
  if (args.includes("--meta")) return await meta(projectDir, sessionId);

  const msgs = await parseMessages(projectDir, sessionId, maxChars, lastN);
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
