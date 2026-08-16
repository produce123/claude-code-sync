#!/usr/bin/env node
/**
 * classify-session.mjs — 按会话内容自动识别所属子项目。
 *
 * 升级背景：标签机制从「进入 <项目> 手动打标签」升级为「按内容自动分类」。
 * 会话主要作用于哪个子项目，就自动打哪个项目的标签；只有闲聊或不涉及任何
 * 子项目的工作才归入根项目（root）。
 *
 * 证据规则（同一行内去重 + 每行封顶，防单次工具输出刷权重）：
 *   - 路径证据（权重 2）：归一化后命中 <工作区根>/<项目名>/ 的绝对路径（工具调用 input、
 *     工具结果输出、正文均计入）。同一行内相同路径只算一次，且每行最多计 3 次。
 *   - 提及证据（权重 1）：真实用户消息里出现项目目录名。仅限不含 CJK 的独特目录名
 *     （"测试" 这类常见词不参与提及匹配，避免闲聊"测试一下"误判）。
 *
 * 判定：
 *   - 总分 >= 2 的最高分项目胜出 → 打该项目标签；
 *   - 总分 0（无任何证据）→ root；
 *   - 最高两名并列 → root（模糊不硬归，宁可归根）。
 *
 * 子项目发现：工作区根下带 .claude/CLAUDE.md 的子目录（工作台约定每子项目必有）。
 * 已打标签但目录被删的项目名也并入 knownNames，保证旧会话仍可归类。
 *
 * 用法：
 *   node classify-session.mjs <jsonl路径> [--root <工作区根>] [--known 项目,项目...]
 *   node classify-session.mjs --archive <sessionId> [--root <工作区根>]
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

/** 路径归一化：兼容 Windows 反斜杠 / JSON 转义反斜杠 / git-bash /c/ 三种形态，统一小写 + 正斜杠。 */
function norm(s) {
  return s
    .replace(/\\\\/g, "/") // JSON 转义反斜杠（\\ → /）
    .replace(/\\/g, "/") // 普通反斜杠（\ → /）
    .replace(/\b([A-Za-z]):/g, (_, p) => `${p.toLowerCase()}:`) // C:\ → c:
    .replace(/(^|[^a-z0-9])\/c(?=\/)/g, "$1c:") // git-bash /c/Users → c:/Users
    .replace(/\/{2,}/g, "/") // 折叠重复斜杠
    .toLowerCase();
}

function hasCjk(s) {
  return /[\u4e00-\u9fff]/.test(s);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 发现子项目：工作区根下带 .claude/CLAUDE.md 的子目录。
 * knownNames（如标签库里已有项目名）也并入，兼容项目目录被删的旧会话。
 */
export async function discoverProjects(workspaceRoot, knownNames = []) {
  const projects = new Set(knownNames.filter(Boolean));
  let dirs = [];
  try {
    dirs = await readdir(workspaceRoot);
  } catch {}
  for (const d of dirs) {
    if (d.startsWith(".")) continue;
    let isDir = false;
    try {
      isDir = (await stat(join(workspaceRoot, d))).isDirectory();
    } catch {}
    if (!isDir) continue;
    try {
      if ((await stat(join(workspaceRoot, d, ".claude", "CLAUDE.md"))).isFile()) projects.add(d);
    } catch {}
  }
  return [...projects];
}

/** 对一段归一化文本，返回各项目的路径证据 / 提及证据（同一段内去重、路径每行封顶 3）。 */
function evidence(normText, projects, rootMarker) {
  const path = {};
  const name = {};
  for (const p of projects) {
    const marker = `${rootMarker}/${norm(p)}`;
    const pathRe = new RegExp(escapeRegExp(marker) + "(?![a-z0-9])", "g");
    const hits = normText.match(pathRe);
    if (hits) path[p] = Math.min(hits.length, 3);
    if (!hasCjk(p)) {
      const nameRe = new RegExp("(^|[^a-z0-9])" + escapeRegExp(norm(p)) + "(?![a-z0-9])", "g");
      if (nameRe.test(normText)) name[p] = 1;
    }
  }
  return { path, name };
}

/** 单行 entry 的完整文本（含 tool_use input、text、tool_result 输出），用于路径证据。 */
function entryText(entry) {
  try {
    return JSON.stringify(entry.message ?? entry);
  } catch {
    return "";
  }
}

/** 真实人类用户消息（与 transcript-dump.mjs 判定一致），仅它的文本参与提及证据。 */
function isRealUserMessage(entry) {
  return (
    entry.type === "user" &&
    entry.message?.role === "user" &&
    entry.origin?.kind === "human" &&
    !entry.isSidechain
  );
}

/** 提取用户消息的纯文本块（去掉 tool_use / tool_result），用于提及证据。 */
function userText(entry) {
  const c = entry.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n");
}

/**
 * 分类一个会话 jsonl，返回项目名或 "root"。
 * @param {string} filePath 会话存档的绝对路径
 * @param {string} workspaceRoot 工作区根（决定子项目发现与路径前缀）
 * @param {string[]} knownNames 已知项目名（标签库兜底）
 */
export async function classifySession(filePath, workspaceRoot, knownNames = []) {
  const projects = await discoverProjects(workspaceRoot, knownNames);
  const rootMarker = norm(workspaceRoot);
  const scores = Object.fromEntries(projects.map((p) => [p, 0]));
  const raw = await readFile(filePath, "utf-8");

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === "queue-operation" || entry.type === "file-history-snapshot") continue;

    const { path: pathHits } = evidence(norm(entryText(entry)), projects, rootMarker);
    for (const p of projects) scores[p] += (pathHits[p] ?? 0) * 2;

    if (isRealUserMessage(entry)) {
      const { name: nameHits } = evidence(norm(userText(entry)), projects, rootMarker);
      for (const p of projects) scores[p] += nameHits[p] ?? 0;
    }
  }

  const ranked = Object.entries(scores)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < 2) return "root";
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return "root"; // 并列 → 模糊不硬归
  return ranked[0][0];
}

/** 定位某会话在 ~/.claude/projects 各项目子目录下的存档路径。 */
async function findSessionArchivePath(sessionId) {
  const projectsRoot = join(homedir(), ".claude", "projects");
  let dirs;
  try {
    dirs = await readdir(projectsRoot);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const f = join(projectsRoot, d, `${sessionId}.jsonl`);
    try {
      await stat(f);
      return f;
    } catch {}
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const get = (n) => {
    const i = args.indexOf(n);
    return i > -1 ? args[i + 1] : undefined;
  };
  const root = get("--root") || process.cwd();
  const known = (get("--known") || "").split(",").filter(Boolean);
  const archiveId = get("--archive");

  let filePath = args.find((a) => !a.startsWith("--"));
  if (archiveId) filePath = await findSessionArchivePath(archiveId);
  if (!filePath) {
    console.error("用法: node classify-session.mjs <jsonl路径> [--root <工作区根>] [--known 项目,...] | --archive <sessionId>");
    process.exit(1);
  }

  const project = await classifySession(filePath, root, known);
  console.log(project);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
