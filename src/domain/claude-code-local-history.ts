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

// Six years of months at 7 metrics each stays under the importer's 512 rows.
const MAX_MONTHS = 72;
export const CLAUDE_CODE_LOCAL_LIMITS = { months: MAX_MONTHS } as const;
const PAD = 2;
const MONTH_LENGTH = "YYYY-MM".length;
const DAY_LENGTH = "YYYY-MM-DD".length;
const STAMP_LENGTH = "YYYYMMDDHHMMSS".length;

type Usage = { input: number; output: number; cacheRead: number; cacheCreation: number };
type Event = { session: string; day: string; message: string | null; usage: Usage | null };
type Bucket = { sessions: Set<string>; days: Set<string>; messages: Map<string, Usage> };

const METRICS = [
  { key: "sessions", unit: "sessions", aggregation: "DISTINCT", read: (bucket: Bucket) => bucket.sessions.size },
  { key: "active_days", unit: "days", aggregation: "DISTINCT", read: (bucket: Bucket) => bucket.days.size },
  { key: "responses", unit: "responses", aggregation: "NON_ADDITIVE", read: (bucket: Bucket) => bucket.messages.size },
  { key: "input_tokens", unit: "tokens", aggregation: "NON_ADDITIVE", read: (bucket: Bucket) => total(bucket, "input") },
  { key: "output_tokens", unit: "tokens", aggregation: "NON_ADDITIVE", read: (bucket: Bucket) => total(bucket, "output") },
  { key: "cache_read_tokens", unit: "tokens", aggregation: "NON_ADDITIVE", read: (bucket: Bucket) => total(bucket, "cacheRead") },
  { key: "cache_creation_tokens", unit: "tokens", aggregation: "NON_ADDITIVE", read: (bucket: Bucket) => total(bucket, "cacheCreation") },
] as const;

const total = (bucket: Bucket, field: keyof Usage) => [...bucket.messages.values()].reduce((sum, usage) => sum + usage[field], 0);
const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0);
const emptyBucket = (): Bucket => ({ sessions: new Set(), days: new Set(), messages: new Map() });

function localDay(timestamp: string, timeZone: string): string | null {
  const instant = new Date(timestamp);
  if (Number.isNaN(instant.getTime())) return null;
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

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
  const message_ = usage && typeof body.id === "string" ? `${body.id}:${typeof requestId === "string" ? requestId : ""}` : null;
  return { session: sessionId, day, message: message_, usage };
}

function addEvent(bucket: Bucket, event: Event) {
  bucket.sessions.add(event.session);
  bucket.days.add(event.day);
  if (event.message && event.usage) bucket.messages.set(event.message, event.usage);
}

function lastDayOfMonth(month: string): string {
  const [year, monthIndex] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  return `${month}-${String(last).padStart(PAD, "0")}`;
}

export type ClaudeCodeLocalOptions = { capturedAt: string; timezone: string; sourceAlias?: string; deviceAlias?: string | null };

export function buildClaudeCodeLocalPacket(lines: Iterable<string>, options: ClaudeCodeLocalOptions) {
  const events = [...lines].map(line => parseEvent(line, options.timezone)).filter((event): event is Event => event !== null);
  if (!events.length) throw new Error("No Claude Code activity found in these logs.");
  const months = events.reduce((map, event) => {
    const month = event.day.slice(0, MONTH_LENGTH);
    addEvent(map.get(month) ?? map.set(month, emptyBucket()).get(month)!, event);
    return map;
  }, new Map<string, Bucket>());
  if (months.size > CLAUDE_CODE_LOCAL_LIMITS.months) throw new Error(`More than ${CLAUDE_CODE_LOCAL_LIMITS.months} months of history; split the logs.`);
  const all = events.reduce((bucket, event) => { addEvent(bucket, event); return bucket; }, emptyBucket());
  const days = [...all.days].sort();
  const captureDay = options.capturedAt.slice(0, DAY_LENGTH);
  const row = (scope: string, start: string, end: string, bucket: Bucket) => METRICS.map(metric => ({
    id: `${scope}:${metric.key}`, metric: metric.key, value: String(metric.read(bucket)), unit: metric.unit,
    period: { kind: "date" as const, start, end: end > captureDay && start <= captureDay ? captureDay : end, timezone: options.timezone },
    scope: "DEVICE" as const, coverage: "PARTIAL" as const, temporality: "DELTA" as const, aggregation: metric.aggregation,
    // A month and the whole span count the same activity; never add them.
    overlapGroup: metric.key,
  }));
  const measurements = [
    ...[...months.keys()].sort().flatMap(month => row(month, `${month}-01`, lastDayOfMonth(month), months.get(month)!)),
    ...row("all", days[0], days.at(-1)!, all),
  ];
  return {
    format: "proper-measurements-v1" as const,
    // Keeps only digits: "2026-12-02T16:00:00.000Z" becomes "20261202160000"; "T", "-" and ":" are dropped.
    captureId: `claude-code-local-${options.capturedAt.replace(/[^0-9]/g, "").slice(0, STAMP_LENGTH)}`,
    capturedAt: options.capturedAt,
    source: { namespace: "claude-code-local", identityBasis: "OWNER_SUPPLIED" as const, sourceAlias: options.sourceAlias ?? "local-logs",
      ownerAlias: null, accountAlias: null, workspaceAlias: null, deviceAlias: options.deviceAlias ?? null },
    measurements,
  };
}
