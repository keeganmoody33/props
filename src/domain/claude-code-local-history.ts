/**
 * Turns Claude Code's local session logs (~/.claude/projects/**.jsonl) into a
 * proper-measurements-v1 packet the hosted importer accepts.
 *
 * Only counts leave this function: sessions, active days, responses and token
 * totals per month. Prompts, responses, file paths, session and message ids and
 * model names are read past and never copied.
 *
 * Coverage is always PARTIAL: the logs hold one device's history, and Claude
 * Code deletes old logs (30 days unless `cleanupPeriodDays` is raised).
 */
import { buildLocalUsagePacket, localDay, monthOf, type LocalMetric, type LocalPacketOptions, type LocalPeriod } from "./local-usage-packet.ts";

type Usage = { input: bigint; output: bigint; cacheRead: bigint; cacheCreation: bigint };
type Event = { session: string; day: string; message: string | null; usage: Usage | null };
type Bucket = { sessions: Set<string>; days: Set<string>; messages: Map<string, Usage> };

export const CLAUDE_CODE_METRICS: readonly LocalMetric[] = [
  { key: "sessions", unit: "sessions", aggregation: "DISTINCT" },
  { key: "active_days", unit: "days", aggregation: "DISTINCT" },
  { key: "responses", unit: "responses", aggregation: "NON_ADDITIVE" },
  { key: "input_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "output_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "cache_read_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "cache_creation_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  // Input, output, cache read and cache creation added together.
  { key: "total_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
];

const count = (value: unknown) => BigInt(Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0);
const emptyBucket = (): Bucket => ({ sessions: new Set(), days: new Set(), messages: new Map() });
const sum = (bucket: Bucket, field: keyof Usage) => [...bucket.messages.values()].reduce((total, usage) => total + usage[field], BigInt(0));

function parseEvent(line: string, timeZone: string): Event | null {
  let record: unknown;
  try { record = JSON.parse(line); } catch { return null; }
  if (!record || typeof record !== "object") return null;
  const { type, sessionId, timestamp, requestId, message } = record as Record<string, unknown>;
  if ((type !== "user" && type !== "assistant") || typeof sessionId !== "string" || typeof timestamp !== "string") return null;
  const day = localDay(timestamp, timeZone);
  if (!day) return null;
  const body = message && typeof message === "object" ? message as Record<string, unknown> : {};
  const raw = type === "assistant" && body.usage && typeof body.usage === "object" ? body.usage as Record<string, unknown> : null;
  const usage = raw ? { input: count(raw.input_tokens), output: count(raw.output_tokens), cacheRead: count(raw.cache_read_input_tokens), cacheCreation: count(raw.cache_creation_input_tokens) } : null;
  // A response can be logged more than once; its message and request ids name it.
  const key = usage && typeof body.id === "string" ? `${body.id}:${typeof requestId === "string" ? requestId : ""}` : null;
  return { session: sessionId, day, message: key, usage };
}

function addEvent(bucket: Bucket, event: Event) {
  bucket.sessions.add(event.session);
  bucket.days.add(event.day);
  if (event.message && event.usage) bucket.messages.set(event.message, event.usage);
}

function period(bucket: Bucket): LocalPeriod {
  const tokens = { input_tokens: sum(bucket, "input"), output_tokens: sum(bucket, "output"), cache_read_tokens: sum(bucket, "cacheRead"), cache_creation_tokens: sum(bucket, "cacheCreation") };
  const total = Object.values(tokens).reduce((all, value) => all + value, BigInt(0));
  return { days: bucket.days, values: {
    sessions: BigInt(bucket.sessions.size), active_days: BigInt(bucket.days.size), responses: BigInt(bucket.messages.size), ...tokens, total_tokens: total,
  } };
}

export function buildClaudeCodeLocalPacket(lines: Iterable<string>, options: LocalPacketOptions) {
  const events = [...lines].map(line => parseEvent(line, options.timezone)).filter((event): event is Event => event !== null);
  if (!events.length) throw new Error("No Claude Code activity found in these logs.");
  const months = events.reduce((map, event) => {
    const month = monthOf(event.day);
    addEvent(map.get(month) ?? map.set(month, emptyBucket()).get(month)!, event);
    return map;
  }, new Map<string, Bucket>());
  const all = events.reduce((bucket, event) => { addEvent(bucket, event); return bucket; }, emptyBucket());
  const periods = new Map([...months].map(([month, bucket]) => [month, period(bucket)]));
  return buildLocalUsagePacket("claude-code-local", CLAUDE_CODE_METRICS, periods, period(all), options);
}
