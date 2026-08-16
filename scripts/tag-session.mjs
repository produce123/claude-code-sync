#!/usr/bin/env node
/**
 * tag-session.mjs — 会话「项目标签」管理（工具自身数据，与只读存档分离）。
 *
 * 背景：从工作站根目录启动 Claude Code 时，所有会话都写进根项目的存档
 * （~/.claude/projects/<sanitized-cwd>/）。"进入子项目"只是概念切换，物理 cwd 不变，
 * 所以按 cwd 归档无法区分会话属于哪个子项目。解决方案：说"进入 <项目>"时，
 * 给当前会话打上项目标签；/同步 读取标签库，按项目归档会话。
 *
 * 标签存在 ~/.claude/sync-tags.json，是本工具的 OWN 数据（可读写）。
 * 绝不写入/修改/删除 ~/.claude/projects/ 下任何 jsonl，也绝不改动 ~/.happy/。
 *
 * 用法：
 *   node tag-session.mjs --set <项目名>                       # 手动给当前会话打标签（manual=true，优先于自动）
 *   node tag-session.mjs --set <项目名> --session <会话ID>     # 手动给指定会话打标签
 *   node tag-session.mjs --set <项目名> --session <ID> --dir <路径>  # 同时指定存档所在项目路径
 *   node tag-session.mjs --clear [--session <会话ID>]         # 清除标签（交给会话结束时的自动分类）
 *   node tag-session.mjs --auto [--session <会话ID>] [--file <jsonl路径>] [--root <工作区根>]
 *                                                              # 按内容自动分类并打标签（跳过手动标签）
 *   node tag-session.mjs --retag [--dry-run] [--root <工作区根>] # 重排根存档全部会话（跳过手动标签）
 *   node tag-session.mjs --list [--project <项目名>]          # 列出标签（可按项目过滤）
 *   node tag-session.mjs --projects                           # 列出已打标签的项目（含计数）
 *
 * 自动分类：由 classify-session.mjs 按会话内容识别「主要作用于哪个子项目」，
 * 与 --set 的手动标签并存；手动标签（manual=true）永远不被 --auto / --retag 覆盖。
 */
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { classifySession } from "./classify-session.mjs";

/** 标签库路径：~/.claude/sync-tags.json（工具自有数据） */
export function tagsPath() {
  return join(homedir(), ".claude", "sync-tags.json");
}

/** 在 ~/.claude/projects 的各项目子目录下定位某会话的存档，返回 sanitized 目录名（如 c--users-alice-desktop-workspace）。 */
async function findSessionArchive(sessionId) {
  const projectsRoot = join(homedir(), ".claude", "projects");
  let dirs;
  try {
    dirs = await readdir(projectsRoot);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    try {
      await stat(join(projectsRoot, d, `${sessionId}.jsonl`));
      return d;
    } catch {}
  }
  return undefined;
}

/** 存档目录脱敏规则：与 transcript-dump.mjs 保持一致 */
function sanitizeCwd(cwd) {
  return cwd.toLowerCase().replace(/[^a-z0-9]/g, "-");
}

async function loadTags() {
  try {
    return JSON.parse(await readFile(tagsPath(), "utf-8"));
  } catch {
    return {};
  }
}

async function saveTags(tags) {
  await writeFile(tagsPath(), JSON.stringify(tags, null, 2), "utf-8");
}

/**
 * 找当前会话 ID。优先 CLAUDE_CODE_SESSION_ID（本进程是主会话时一定有）；
 * 兜底：取当前项目存档里 mtime 最新的 jsonl（如从子进程/插件上下文调用时）。
 */
async function findCurrentSessionId() {
  if (process.env.CLAUDE_CODE_SESSION_ID) return process.env.CLAUDE_CODE_SESSION_ID;
  const projectDir = join(homedir(), ".claude", "projects", sanitizeCwd(process.cwd()));
  let files;
  try {
    files = (await readdir(projectDir)).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return undefined;
  }
  let latest = null;
  for (const f of files) {
    const st = await stat(join(projectDir, f));
    if (!latest || st.mtime > latest.mtime) latest = { id: f.replace(".jsonl", ""), mtime: st.mtime };
  }
  return latest?.id;
}

function parseArgs(args) {
  const get = (name) => {
    const i = args.indexOf(name);
    return i > -1 ? args[i + 1] : undefined;
  };
  return {
    set: get("--set"),
    session: get("--session"),
    dir: get("--dir"),
    file: get("--file"),
    project: get("--project"),
    root: get("--root"),
    list: args.includes("--list"),
    projects: args.includes("--projects"),
    auto: args.includes("--auto"),
    retag: args.includes("--retag"),
    clear: args.includes("--clear"),
    dryRun: args.includes("--dry-run"),
  };
}

/** 读取 stdin（SessionEnd 钩子会通过 stdin 传入 JSON：session_id / transcript_path / cwd）。TTY 下不读。 */
function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

/**
 * --auto：按内容自动分类并打标签（用于 SessionEnd 钩子 / 单会话补标）。
 * 会话 ID 优先级：--session 参数 > CLAUDE_CODE_SESSION_ID > stdin(session_id) > 存档最新。
 * 存档路径优先级：--file 参数 > stdin(transcript_path) > 自动定位。
 * 已手动打标签（manual=true）的会话跳过，不覆盖用户明确意图。
 */
async function autoTag({ session: sessionArg, file: fileArg, root }) {
  const workspaceRoot = root || process.cwd();

  let sessionId = sessionArg || process.env.CLAUDE_CODE_SESSION_ID;
  let stdinJson = {};
  if (!sessionId && !fileArg) {
    const raw = await readStdin();
    try {
      stdinJson = JSON.parse(raw || "{}");
    } catch {}
  }
  sessionId = sessionId || stdinJson.session_id;
  const transcriptPath = fileArg || stdinJson.transcript_path;

  if (!sessionId) {
    sessionId = await findCurrentSessionId();
  }
  if (!sessionId || !transcriptPath) {
    console.error("无法确定会话 ID 或存档路径。可用 --session <会话ID> --file <jsonl路径> 显式指定。");
    process.exit(1);
  }

  const tags = await loadTags();
  const existing = tags[sessionId];
  if (existing && existing.manual !== false) {
    console.log(`已手动打标签（${existing.project}），自动分类跳过。`);
    return;
  }

  const known = [...new Set(Object.values(tags).map((t) => t.project).filter(Boolean))];
  let project;
  try {
    project = await classifySession(transcriptPath, workspaceRoot, known);
  } catch (e) {
    console.error(`自动分类失败（${transcriptPath}）：${e.message}`);
    process.exit(1);
  }

  if (project === "root") {
    if (existing) delete tags[sessionId]; // 归根即不标，/同步 自然归入「根项目」
    console.log(`会话 ${sessionId} → [根]（自动分类，无子项目证据）`);
  } else {
    tags[sessionId] = { project, dir: sanitizeCwd(workspaceRoot), updatedAt: new Date().toISOString(), manual: false, auto: true };
    console.log(`已自动打标签：会话 ${sessionId} → 项目「${project}」`);
  }
  await saveTags(tags);
}

/**
 * --retag：重排根存档全部会话 —— 逐个按内容自动分类并打标签。
 * 跳过手动标签（manual=true）；--dry-run 只预览不写。
 */
async function retagAll({ dryRun, root }) {
  const workspaceRoot = root || process.cwd();
  const archiveDir = join(homedir(), ".claude", "projects", sanitizeCwd(workspaceRoot));
  let files;
  try {
    files = (await readdir(archiveDir)).filter((f) => f.endsWith(".jsonl"));
  } catch {
    console.error(`根存档不存在：${archiveDir}`);
    process.exit(1);
  }

  const tags = await loadTags();
  const known = [...new Set(Object.values(tags).map((t) => t.project).filter(Boolean))];
  const changed = [];
  files.sort();

  for (const f of files) {
    const sessionId = f.replace(".jsonl", "");
    const existing = tags[sessionId];
    if (existing && existing.manual !== false) {
      console.log(`⏭ 跳过（手动标签）: ${sessionId} → ${existing.project}`);
      continue;
    }
    let project;
    try {
      project = await classifySession(join(archiveDir, f), workspaceRoot, known);
    } catch (e) {
      console.error(`✗ 分类失败 ${sessionId}: ${e.message}`);
      continue;
    }
    const oldTag = existing ? existing.project : "（未标记）";
    if (project === "root") {
      if (existing) {
        delete tags[sessionId];
        changed.push(`${sessionId}: ${oldTag} → [根]`);
      } else {
        console.log(`— ${sessionId} → [根]（无变化）`);
      }
    } else if (existing?.project === project) {
      console.log(`— ${sessionId} → ${project}（无变化）`);
    } else {
      tags[sessionId] = { project, dir: sanitizeCwd(workspaceRoot), updatedAt: new Date().toISOString(), manual: false, auto: true };
      changed.push(`${sessionId}: ${oldTag} → ${project}`);
    }
  }

  if (!dryRun && changed.length) await saveTags(tags);
  console.log(`\n${dryRun ? "[dry-run] " : ""}完成。变更 ${changed.length} 个会话：`);
  for (const c of changed) console.log(`  ${c}`);
}

async function main() {
  const args = process.argv.slice(2);
  const { set, session, dir, file, project, root, list, projects, auto, retag, clear, dryRun } = parseArgs(args);

  if (set) {
    const sessionId = session || (await findCurrentSessionId());
    if (!sessionId) {
      console.error("无法确定当前会话 ID（CLAUDE_CODE_SESSION_ID 未设置且存档目录不存在）。可用 --session <会话ID> 显式指定。");
      process.exit(1);
    }
    // 存档目录优先级：--dir 显式 > 自动定位会话真实存档 > cwd 兜底。
    // 工作站模式下 cwd 常与会话实际存档不一致（都混存在根项目），必须自动定位。
    const archiveDir = dir || (await findSessionArchive(sessionId)) || process.cwd();
    const tags = await loadTags();
    tags[sessionId] = { project: set, dir: archiveDir, updatedAt: new Date().toISOString(), manual: true };
    await saveTags(tags);
    console.log(`已手动打标签：会话 ${sessionId} → 项目「${set}」（存档目录：${archiveDir}）`);
    return;
  }

  if (clear) {
    const sessionId = session || (await findCurrentSessionId());
    if (!sessionId) {
      console.error("无法确定当前会话 ID。可用 --session <会话ID> 显式指定。");
      process.exit(1);
    }
    const tags = await loadTags();
    if (tags[sessionId]) {
      delete tags[sessionId];
      await saveTags(tags);
      console.log(`已清除标签：会话 ${sessionId}（会话结束时自动分类将按内容重新判定）`);
    } else {
      console.log(`会话 ${sessionId} 本就无标签。`);
    }
    return;
  }

  if (auto) {
    return await autoTag({ session, file, root });
  }

  if (retag) {
    return await retagAll({ dryRun, root });
  }

  if (projects) {
    const tags = await loadTags();
    const counts = {};
    for (const t of Object.values(tags)) counts[t.project] = (counts[t.project] || 0) + 1;
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (!rows.length) {
      console.log("（标签库为空——还没有任何会话被打过项目标签）");
      return;
    }
    for (const [name, n] of rows) console.log(`${name}\t${n} 个会话`);
    return;
  }

  if (list) {
    const tags = await loadTags();
    const entries = Object.entries(tags).filter(([, t]) => !project || t.project === project);
    entries.sort((a, b) => (b[1].updatedAt || "").localeCompare(a[1].updatedAt || ""));
    if (!entries.length) {
      console.log(project ? `项目「${project}」暂无已标记会话。` : "（标签库为空——还没有任何会话被打过项目标签）");
      return;
    }
    for (const [id, t] of entries) console.log(`${id}\t${t.project}\t${t.dir}\t${t.updatedAt || ""}`);
    return;
  }

  console.error("用法: node tag-session.mjs --set <项目名> [--session <ID>] [--dir <路径>] | --clear [--session <ID>] | --auto [--session <ID>] [--file <jsonl>] [--root <根>] | --retag [--dry-run] [--root <根>] | --list [--project <项目名>] | --projects");
  process.exit(1);
}

await main();
