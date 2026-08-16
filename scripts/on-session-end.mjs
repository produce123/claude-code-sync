#!/usr/bin/env node
/**
 * on-session-end.mjs — SessionEnd 钩子入口：会话结束时自动按内容打项目标签。
 *
 * 背景：Claude Code 的 SessionEnd 钩子有默认 1.5s 预算，且异步工作可能被提前终止
 * （anthropics/claude-code#41577）。因此本脚本只做两件快事：
 *   1. 从 stdin 读出 session_id / transcript_path / cwd（JSON）；
 *   2. spawn 一个 detached 的子进程去跑 tag-session.mjs --auto，然后立即退出。
 * 真正的分类与写标签在分离子进程里完成，不受钩子预算影响。
 *
 * 由 hooks/hooks.json 挂载：node ${CLAUDE_PLUGIN_ROOT}/scripts/on-session-end.mjs
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const stdinData = await new Promise((resolve) => {
  let data = "";
  process.stdin.setEncoding("utf-8");
  process.stdin.on("data", (c) => (data += c));
  process.stdin.on("end", () => resolve(data));
  process.stdin.on("error", () => resolve(""));
});

let input = {};
try {
  input = JSON.parse(stdinData || "{}");
} catch {}

const sessionId = input.session_id;
const transcriptPath = input.transcript_path;
if (!sessionId || !transcriptPath) {
  console.error("on-session-end: 缺少 session_id 或 transcript_path", input);
  process.exit(1);
}

const tagScript = join(dirname(fileURLToPath(import.meta.url)), "tag-session.mjs");
const childArgs = [tagScript, "--auto", "--session", sessionId, "--file", transcriptPath];
if (input.cwd) childArgs.push("--root", input.cwd);

// detached + unref：父进程（钩子）退出后子进程继续存活，完成分类与写标签
const child = spawn(process.execPath, childArgs, { detached: true, stdio: "ignore" });
child.unref();
console.error(`on-session-end: 已分离后台分类会话 ${sessionId}`);
