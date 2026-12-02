#!/usr/bin/env node
// Prints a proper-measurements-v1 packet of your Claude Code usage, built from
// the local session logs on this device. Only counts are printed: no prompts,
// responses, paths, session ids or model names. Nothing is uploaded.
//
//   node scripts/claude-code-local-packet.mjs --timezone America/New_York > claude-code.json
//
// Options: --dir <path> (default ~/.claude/projects), --timezone <IANA zone>
// (default this machine's), --alias <name> (default local-logs).
// Upload the file at /app/collection > Another tool, named "Claude Code".
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { buildClaudeCodeLocalPacket } from "../src/domain/claude-code-local-history.ts";

const MAX_FILES = 20_000;

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

async function logFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    // Symlinks are skipped so the walk stays inside the log folder.
    if ((await lstat(path)).isSymbolicLink()) return [];
    if (entry.isDirectory()) return logFiles(path);
    return entry.isFile() && entry.name.endsWith(".jsonl") ? [path] : [];
  }));
  return nested.flat();
}

async function* lines(files) {
  for (const file of files) yield* createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
}

try {
  const dir = option("dir", join(homedir(), ".claude", "projects"));
  const timezone = option("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  const files = await logFiles(dir);
  if (!files.length || files.length > MAX_FILES) throw new Error(`Found ${files.length} log files in ${dir}.`);
  const collected = [];
  for await (const line of lines(files)) collected.push(line);
  const packet = buildClaudeCodeLocalPacket(collected, { capturedAt: new Date().toISOString(), timezone, sourceAlias: option("alias", "local-logs") });
  process.stdout.write(`${JSON.stringify(packet, null, 2)}\n`);
  console.error(`Read ${files.length} log files. Coverage is partial: this device only, and Claude Code removes logs older than its cleanupPeriodDays setting.`);
} catch (error) {
  console.error(`Could not build the packet: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
}
