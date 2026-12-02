/**
 * Shared shape for usage packets built from logs on the owner's own device.
 * Each metric gets one row per month plus one row for the whole span, all in
 * the proper-measurements-v1 format the hosted importer accepts.
 */

// Six years of months stays under the importer's 512 rows at 8 metrics.
export const LOCAL_PACKET_MAX_MONTHS = 60;
const PAD = 2;
const MONTH_LENGTH = "YYYY-MM".length;
const DAY_LENGTH = "YYYY-MM-DD".length;
const STAMP_LENGTH = "YYYYMMDDHHMMSS".length;

export type LocalMetric = { key: string; unit: string; aggregation: "DISTINCT" | "NON_ADDITIVE" };
export type LocalPeriod = { values: Record<string, bigint>; days: ReadonlySet<string> };
export type LocalPacketOptions = { capturedAt: string; timezone: string; sourceAlias?: string; deviceAlias?: string | null };

/** The owner's calendar day (YYYY-MM-DD) for an instant, or null when the instant is unreadable. */
export function localDay(timestamp: string, timeZone: string): string | null {
  const instant = new Date(timestamp);
  if (Number.isNaN(instant.getTime())) return null;
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

export const monthOf = (day: string) => day.slice(0, MONTH_LENGTH);

function lastDayOfMonth(month: string): string {
  const [year, monthIndex] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  return `${month}-${String(last).padStart(PAD, "0")}`;
}

export function buildLocalUsagePacket(namespace: string, metrics: readonly LocalMetric[], months: ReadonlyMap<string, LocalPeriod>, all: LocalPeriod, options: LocalPacketOptions) {
  if (!all.days.size) throw new Error(`No ${namespace} activity found in these logs.`);
  if (months.size > LOCAL_PACKET_MAX_MONTHS) throw new Error(`More than ${LOCAL_PACKET_MAX_MONTHS} months of history; split the logs.`);
  const days = [...all.days].sort();
  const captureDay = options.capturedAt.slice(0, DAY_LENGTH);
  const rows = (scope: string, start: string, end: string, period: LocalPeriod) => metrics.map(metric => ({
    id: `${scope}:${metric.key}`, metric: metric.key, value: String(period.values[metric.key] ?? BigInt(0)), unit: metric.unit,
    period: { kind: "date" as const, start, end: end > captureDay && start <= captureDay ? captureDay : end, timezone: options.timezone },
    scope: "DEVICE" as const, coverage: "PARTIAL" as const, temporality: "DELTA" as const, aggregation: metric.aggregation,
    // A month and the whole span count the same activity; never add them.
    overlapGroup: metric.key,
  }));
  return {
    format: "proper-measurements-v1" as const,
    // Keeps only digits: "2026-12-02T16:00:00.000Z" becomes "20261202160000".
    captureId: `${namespace}-${[...options.capturedAt].filter(char => char >= "0" && char <= "9").join("").slice(0, STAMP_LENGTH)}`,
    capturedAt: options.capturedAt,
    source: { namespace, identityBasis: "OWNER_SUPPLIED" as const, sourceAlias: options.sourceAlias ?? "local-logs",
      ownerAlias: null, accountAlias: null, workspaceAlias: null, deviceAlias: options.deviceAlias ?? null },
    measurements: [
      ...[...months.keys()].sort().flatMap(month => rows(month, `${month}-01`, lastDayOfMonth(month), months.get(month)!)),
      ...rows("all", days[0], days.at(-1)!, all),
    ],
  };
}
