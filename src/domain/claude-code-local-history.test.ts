import { describe, expect, test } from "vitest";
import { buildClaudeCodeLocalPacket } from "./claude-code-local-history";
import { parseMeasurementImport, reviewMeasurementImports } from "./measurements";

const capturedAt = "2026-12-02T16:00:00.000Z";
const assistant = (session: string, at: string, id: string, usage: Record<string, number>, extra: Record<string, unknown> = {}) => JSON.stringify({
  type: "assistant", sessionId: session, timestamp: at, requestId: `req-${id}`,
  message: { id, role: "assistant", model: "claude-private-model", content: [{ type: "text", text: "SECRET RESPONSE" }], usage }, cwd: "/Users/someone/private-client", ...extra,
});
const user = (session: string, at: string) => JSON.stringify({ type: "user", sessionId: session, timestamp: at, message: { role: "user", content: "SECRET PROMPT" }, cwd: "/Users/someone/private-client" });
const INPUT = 10;
const OUTPUT = 20;
const CACHE_READ = 30;
const CACHE_WRITE = 40;
const SMALL_INPUT = 1;
const SMALL_OUTPUT = 2;
const usage = { input_tokens: INPUT, output_tokens: OUTPUT, cache_read_input_tokens: CACHE_READ, cache_creation_input_tokens: CACHE_WRITE };
// 8 metrics for each of two months, plus 8 whole-span rows.
const EXPECTED_ROWS = 24;
// Two full responses plus one small one, all four token kinds added.
const ALL_TOKENS = String((INPUT + OUTPUT + CACHE_READ + CACHE_WRITE) * 2 + SMALL_INPUT + SMALL_OUTPUT);

const lines = [
  user("s1", "2026-10-31T23:30:00.000Z"),
  assistant("s1", "2026-10-31T23:31:00.000Z", "m1", usage),
  // Same message logged twice (streamed chunks, resumed sessions): counted once.
  assistant("s1", "2026-10-31T23:31:00.000Z", "m1", usage),
  user("s2", "2026-11-02T10:00:00.000Z"),
  assistant("s2", "2026-11-02T10:01:00.000Z", "m2", usage),
  assistant("s3", "2026-11-03T10:01:00.000Z", "m3", { input_tokens: SMALL_INPUT, output_tokens: SMALL_OUTPUT }),
  "not json",
  JSON.stringify({ type: "summary", summary: "SECRET SUMMARY" }),
];

describe("Claude Code local history packet", () => {
  test("counts sessions, active days, responses and tokens per month, once per message", () => {
    const packet = buildClaudeCodeLocalPacket(lines, { capturedAt, timezone: "UTC" });
    const value = (id: string) => packet.measurements.find(row => row.id === id)?.value;
    expect([value("2026-10:sessions"), value("2026-10:active_days"), value("2026-10:responses"), value("2026-10:input_tokens"), value("2026-10:cache_read_tokens")]).toEqual(["1", "1", "1", "10", "30"]);
    expect([value("2026-11:sessions"), value("2026-11:active_days"), value("2026-11:responses"), value("2026-11:output_tokens"), value("2026-11:cache_creation_tokens")]).toEqual(["2", "2", "2", "22", "40"]);
    expect([value("all:sessions"), value("all:responses"), value("all:input_tokens"), value("all:total_tokens")]).toEqual(["3", "3", "21", ALL_TOKENS]);
  });

  test("puts months in the owner's time zone and names the covered dates", () => {
    const packet = buildClaudeCodeLocalPacket(lines, { capturedAt, timezone: "America/New_York" });
    // 23:30 UTC on Oct 31 is still Oct 31 in New York; 10:00 UTC Nov 2 is Nov 2.
    expect(packet.measurements.find(row => row.id === "2026-10:sessions")?.period).toEqual({ kind: "date", start: "2026-10-01", end: "2026-10-31", timezone: "America/New_York" });
    expect(packet.measurements.find(row => row.id === "2026-11:sessions")?.period).toEqual({ kind: "date", start: "2026-11-01", end: "2026-11-30", timezone: "America/New_York" });
    expect(packet.measurements.find(row => row.id === "all:sessions")?.period).toEqual({ kind: "date", start: "2026-10-31", end: "2026-11-03", timezone: "America/New_York" });
  });

  test("never carries prompts, responses, paths, session ids or model names", () => {
    const text = JSON.stringify(buildClaudeCodeLocalPacket(lines, { capturedAt, timezone: "UTC" }));
    const leaked = ["SECRET", "private-client", "/Users", "s1", "m1", "req-", "claude-private-model"].filter(secret => text.includes(secret));
    expect(leaked).toEqual([]);
  });

  test("is accepted by the hosted importer as a partial, owner-supplied measurement", () => {
    const text = JSON.stringify(buildClaudeCodeLocalPacket(lines, { capturedAt, timezone: "UTC", sourceAlias: "macbook" }));
    const parsed = parseMeasurementImport(text);
    expect(parsed.adapter).toBe("metric-packet");
    const rows = reviewMeasurementImports([parsed]);
    expect(rows.length).toBe(EXPECTED_ROWS);
    expect(rows.every(row => row.coverage === "PARTIAL" && row.status === "measured")).toBe(true);
  });

  test("refuses an empty history instead of reporting zero", () => {
    // Matches the start of the error, e.g. "No Claude Code activity found…"; rejects "Activity found".
    expect(() => buildClaudeCodeLocalPacket(["not json"], { capturedAt, timezone: "UTC" })).toThrow(/^No Claude Code activity/);
  });
});
