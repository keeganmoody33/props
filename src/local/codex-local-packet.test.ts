import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseMeasurementImport, reviewMeasurementImports } from "../domain/measurements";
import { buildCodexLocalPacket } from "./codex-local-packet";

const capturedAt = "2026-12-02T16:00:00.000Z";
const fixture = (path: string) => ({ lines: readFileSync(`tests/fixtures/codex-rollouts/${path}`, "utf8").split("\n").filter(Boolean) });
const files = [
  fixture("sessions/2026/10/02/rollout-fixture-modern.jsonl"),
  fixture("archived_sessions/rollout-fixture-modern-copy.jsonl"),
  fixture("sessions/2026/10/02/rollout-fixture-legacy.jsonl"),
];
// The fixture's modern response is 30 tokens; the legacy session grows from 50 to 70.
const MODERN_TOKENS = 30;
const LEGACY_INCREASE = 20;
// 8 metrics for one month plus 8 whole-span rows.
const EXPECTED_ROWS = 16;
// Two sessions: the modern one (with its archived copy) and the legacy one.
const SESSIONS = 2;

describe("Codex local history packet", () => {
  test("counts each session and response once, archive copies included", () => {
    const { packet, sessionsRead, filesUnreadable } = buildCodexLocalPacket(files, { capturedAt, timezone: "UTC" });
    const value = (id: string) => packet.measurements.find(row => row.id === id)?.value;
    expect([value("2026-10:sessions"), value("2026-10:responses"), value("2026-10:total_tokens")]).toEqual(["2", "1", String(MODERN_TOKENS + LEGACY_INCREASE)]);
    expect(value("all:active_days")).toBe("1");
    expect([sessionsRead, filesUnreadable]).toEqual([SESSIONS, 0]);
  });

  test("never carries prompts, paths or session ids", () => {
    const text = JSON.stringify(buildCodexLocalPacket(files, { capturedAt, timezone: "UTC" }).packet);
    const leaked = ["SYNTHETIC_PRIVATE", "11111111", "22222222", "resp_"].filter(secret => text.includes(secret));
    expect(leaked).toEqual([]);
  });

  test("is accepted by the hosted importer", () => {
    const parsed = parseMeasurementImport(JSON.stringify(buildCodexLocalPacket(files, { capturedAt, timezone: "UTC" }).packet));
    expect(reviewMeasurementImports([parsed]).length).toBe(EXPECTED_ROWS);
  });
});
