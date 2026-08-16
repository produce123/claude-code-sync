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
 *   node tag-session.mjs --set <项目名>                       # 给当前会话打标签
 *   node tag-session.mjs --set <项目名> --session <会话ID>     # 给指定会话打标签
 *   node tag-session.mjs --set <项目名> --session <ID> --dir <路径>  # 同时指定存档所在项目路径
 *   node tag-session.mjs --list [--project <项目名>]          # 列出标签（可按项目过滤）
 *   node tag-session.mjs --projects                           # 列出已打标签的项目（含计数）
 */
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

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
  return { set: get("--set"), session: get("--session"), dir: get("--dir"), project: get("--project"), list: args.includes("--list"), projects: args.includes("--projects") };
}

async function main() {
  const args = process.argv.slice(2);
  const { set, session, dir, project, list, projects } = parseArgs(args);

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
    tags[sessionId] = { project: set, dir: archiveDir, updatedAt: new Date().toISOString() };
    await saveTags(tags);
    console.log(`已打标签：会话 ${sessionId} → 项目「${set}」（存档目录：${archiveDir}）`);
    return;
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

  console.error("用法: node tag-session.mjs --set <项目名> [--session <ID>] [--dir <路径>] | --list [--project <项目名>] | --projects");
  process.exit(1);
}

await main();
