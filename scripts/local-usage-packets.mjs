#!/usr/bin/env node
// Builds usage packets for Claude Code and Codex from the logs on this device.
// Only counts are written: no prompts, responses, paths, session ids or model
// names. Nothing is uploaded.
//
//   node scripts/local-usage-packets.mjs
//
// Writes claude-code.json and codex.json to ./usage-packets (or --out <dir>).
// Upload each at /app/collection > Another tool, named "Claude Code" or "Codex".
// Options: --timezone <IANA zone> (default this machine's), --claude-dir,
// --codex-dir (defaults ~/.claude/projects and ~/.codex).
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { buildClaudeCodeLocalPacket } from "../src/domain/claude-code-local-history.ts";
import { buildCodexLocalPacket } from "../src/local/codex-local-packet.ts";

const MAX_FILES = 20_000;

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

async function logFiles(dir, matches) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    // Symlinks are skipped so the walk stays inside the log folder.
    if ((await lstat(path)).isSymbolicLink()) return [];
    if (entry.isDirectory()) return logFiles(path, matches);
    return entry.isFile() && matches(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

async function readLines(file) {
  const lines = [];
  for await (const line of createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity })) if (line) lines.push(line);
  return lines;
}

const out = option("out", "usage-packets");
const timezone = option("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
const capturedAt = new Date().toISOString();
await mkdir(out, { recursive: true });

try {
  const files = await logFiles(option("claude-dir", join(homedir(), ".claude", "projects")), name => name.endsWith(".jsonl"));
  if (!files.length || files.length > MAX_FILES) throw new Error(`found ${files.length} log files`);
  const lines = (await Promise.all(files.map(readLines))).flat();
  await writeFile(join(out, "claude-code.json"), `${JSON.stringify(buildClaudeCodeLocalPacket(lines, { capturedAt, timezone }), null, 2)}\n`);
  console.error(`Claude Code: read ${files.length} log files, wrote ${join(out, "claude-code.json")}.`);
} catch (error) {
  console.error(`Claude Code: no packet (${error instanceof Error ? error.message : "unknown error"}).`);
  process.exitCode = 1;
}

try {
  const root = option("codex-dir", join(homedir(), ".codex"));
  const rollout = name => name.startsWith("rollout-") && name.endsWith(".jsonl");
  const paths = [...await logFiles(join(root, "sessions"), rollout), ...await logFiles(join(root, "archived_sessions"), rollout)];
  if (!paths.length || paths.length > MAX_FILES) throw new Error(`found ${paths.length} rollout files`);
  const files = await Promise.all(paths.map(async path => ({ lines: await readLines(path) })));
  const { packet, sessionsRead, filesUnreadable } = buildCodexLocalPacket(files, { capturedAt, timezone });
  await writeFile(join(out, "codex.json"), `${JSON.stringify(packet, null, 2)}\n`);
  console.error(`Codex: read ${sessionsRead} sessions (${filesUnreadable} files unreadable), wrote ${join(out, "codex.json")}.`);
} catch (error) {
  console.error(`Codex: no packet (${error instanceof Error ? error.message : "unknown error"}).`);
  process.exitCode = 1;
}

console.error("Coverage is partial: this device only, and older logs may already be gone.");
