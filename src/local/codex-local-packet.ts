/**
 * Turns Codex's local rollout logs (~/.codex/sessions and archived_sessions)
 * into a proper-measurements-v1 packet, using the reviewed rollout collector
 * for every token count. The collector reads seven days at a time, so each
 * file is read in seven-day windows; a response is counted once by its
 * thread and response identity, and an archived copy of a session counts once.
 *
 * Only counts leave this function. Sessions are counted by their first
 * session_meta record; tokens come from completed-response records and, for
 * older logs with none, from verified increases between cumulative counters.
 */
import { buildLocalUsagePacket, localDay, monthOf, type LocalMetric, type LocalPacketOptions, type LocalPeriod } from "../domain/local-usage-packet.ts";
import { CONNECTION_LIMITS } from "../domain/connection-history.ts";
import { collectCodexRolloutHistory } from "./codex-history-collector.ts";

export const CODEX_METRICS: readonly LocalMetric[] = [
  { key: "sessions", unit: "sessions", aggregation: "DISTINCT" },
  { key: "active_days", unit: "days", aggregation: "DISTINCT" },
  { key: "responses", unit: "responses", aggregation: "NON_ADDITIVE" },
  { key: "input_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "cached_input_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "output_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "reasoning_output_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
  { key: "total_tokens", unit: "tokens", aggregation: "NON_ADDITIVE" },
];
const TOKEN_METRICS = ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"] as const;

type Header = { id: string; at: string; first: string; last: string };
type Bucket = { sessions: Set<string>; days: Set<string>; responses: Set<string>; tokens: Map<string, bigint> };

const emptyBucket = (): Bucket => ({ sessions: new Set(), days: new Set(), responses: new Set(), tokens: new Map(TOKEN_METRICS.map(metric => [metric, BigInt(0)])) });
const addTokens = (bucket: Bucket, metric: string, amount: bigint) => bucket.tokens.set(metric, (bucket.tokens.get(metric) ?? BigInt(0)) + amount);

function header(lines: readonly string[]): Header | null {
  const stamps = lines.map(line => {
    try { const record = JSON.parse(line) as { type?: unknown; timestamp?: unknown; payload?: { id?: unknown } }; return record; } catch { return null; }
  }).filter((record): record is { type?: unknown; timestamp?: unknown; payload?: { id?: unknown } } => record !== null);
  const meta = stamps[0];
  if (!meta || meta.type !== "session_meta" || typeof meta.payload?.id !== "string" || typeof meta.timestamp !== "string") return null;
  const times = stamps.map(record => record.timestamp).filter((at): at is string => typeof at === "string" && !Number.isNaN(Date.parse(at))).sort();
  return { id: meta.payload.id, at: meta.timestamp, first: times[0], last: times.at(-1)! };
}

function windows(first: string, last: string): { start: string; end: string }[] {
  const start = Date.parse(first);
  const steps = Math.floor((Date.parse(last) - start) / CONNECTION_LIMITS.windowMs) + 1;
  return Array.from({ length: steps }, (_, index) => ({
    start: new Date(start + index * CONNECTION_LIMITS.windowMs).toISOString(),
    end: new Date(start + (index + 1) * CONNECTION_LIMITS.windowMs).toISOString(),
  }));
}

/** sessionsRead: distinct sessions read. filesUnreadable: files with no session header, or that the collector refused. */
export type CodexLocalResult = { packet: ReturnType<typeof buildLocalUsagePacket>; sessionsRead: number; filesUnreadable: number };

export function buildCodexLocalPacket(files: readonly { lines: readonly string[] }[], options: LocalPacketOptions): CodexLocalResult {
  const signal = new AbortController().signal;
  // An archived copy of a session repeats the same first session_meta id; keep the longer file.
  const owned = files.map(file => ({ file, head: header(file.lines) }));
  const byThread = owned.reduce((map, entry) => {
    if (!entry.head) return map;
    const kept = map.get(entry.head.id);
    if (!kept || kept.file.lines.length < entry.file.lines.length) map.set(entry.head.id, { file: entry.file, head: entry.head });
    return map;
  }, new Map<string, { file: { lines: readonly string[] }; head: Header }>());
  const months = new Map<string, Bucket>();
  const all = emptyBucket();
  const bucketsFor = (day: string) => [all, months.get(monthOf(day)) ?? months.set(monthOf(day), emptyBucket()).get(monthOf(day))!];
  const seenResponses = new Set<string>();
  const results = [...byThread.values()].map(({ file, head }) => {
    const startDay = localDay(head.at, options.timezone);
    if (startDay) bucketsFor(startDay).forEach(bucket => { bucket.sessions.add(head.id); bucket.days.add(startDay); });
    try {
      const histories = windows(head.first, head.last).map(window => collectCodexRolloutHistory({ window, signal }, [file]));
      histories.flatMap(history => history.responses.rows).filter(row => row.status === "measured").forEach(row => {
        const key = `${row.thread}:${row.response}`;
        const day = localDay(row.at, options.timezone);
        if (seenResponses.has(key) || !day) return;
        seenResponses.add(key);
        bucketsFor(day).forEach(bucket => {
          bucket.days.add(day);
          bucket.responses.add(key);
          TOKEN_METRICS.forEach(metric => addTokens(bucket, metric, BigInt(row.counts[metric] ?? "0")));
        });
      });
      histories.flatMap(history => history.legacy.rows)
        .filter(row => row.status === "measured" && row.delta !== null && (TOKEN_METRICS as readonly string[]).includes(row.metric))
        .forEach(row => {
          const day = localDay(row.at, options.timezone);
          if (!day) return;
          bucketsFor(day).forEach(bucket => { bucket.days.add(day); addTokens(bucket, row.metric, BigInt(row.delta!)); });
        });
      return true;
    } catch {
      return false;
    }
  });
  const period = (bucket: Bucket): LocalPeriod => ({ days: bucket.days, values: {
    sessions: BigInt(bucket.sessions.size), active_days: BigInt(bucket.days.size), responses: BigInt(bucket.responses.size), ...Object.fromEntries(bucket.tokens),
  } });
  const packet = buildLocalUsagePacket("codex-local", CODEX_METRICS, new Map([...months].map(([month, bucket]) => [month, period(bucket)])), period(all), options);
  const headerless = owned.filter(entry => !entry.head).length;
  return { packet, sessionsRead: results.filter(Boolean).length, filesUnreadable: headerless + results.filter(ok => !ok).length };
}
