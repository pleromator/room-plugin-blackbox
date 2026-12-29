// Black Box — tipi, filtri e formattazione del registratore di volo.

export type BlackBoxLevel = "info" | "ok" | "warn" | "error";
export type BlackBoxLevelFilter = "all" | BlackBoxLevel;

export interface BlackBoxRecord {
  id: string;
  at: number;
  kind: string;
  level: BlackBoxLevel;
  threadId: string | null;
  threadTitle: string | null;
  text: string;
  detail: string | null;
}

export interface BlackBoxStats {
  total: number;
  last24h: number;
  errors24h: number;
  warns24h: number;
  threads: number;
  oldestAt: number | null;
  newestAt: number | null;
}

export interface BlackBoxPolicies {
  maxRecords: number;
  retentionDays: number;
}

export interface BlackBoxSnapshot {
  at: number;
  records: BlackBoxRecord[];
  stats: BlackBoxStats;
  policies: BlackBoxPolicies;
}

export interface BlackBoxFilter {
  query?: string;
  level?: BlackBoxLevelFilter;
  kind?: string;
}

export const BLACKBOX_MAX_RECORDS = 1500;
export const BLACKBOX_RETENTION_DAYS = 7;
export const BLACKBOX_RETENTION_MS = BLACKBOX_RETENTION_DAYS * 24 * 3600_000;

const DAY_MS = 24 * 3600_000;

const KIND_LABELS: Record<string, string> = {
  "thread.created": "Thread creato",
  "thread.active": "Turno avviato",
  "thread.idle": "Turno concluso",
  "thread.failed": "Turno fallito",
  "thread.archived": "Thread archiviato",
  "thread.unarchived": "Thread ripristinato",
  "thread.deleted": "Thread eliminato",
  "interaction.pending": "Input richiesto",
  "message.queued": "Messaggio in coda",
  "message.dispatched": "Messaggio inviato",
  "message.cancelled": "Messaggio annullato",
  "system": "Sistema",
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function levelTag(level: BlackBoxLevel): string {
  if (level === "error") return "ERR";
  if (level === "warn") return "WARN";
  if (level === "ok") return "OK";
  return "INFO";
}

export function formatClock(at: number): string {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatStamp(at: number): string {
  return `${formatDay(at)} ${formatClock(at)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatAge(at: number, now = Date.now()): string {
  const delta = Math.max(0, now - at);
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s`;
  if (delta < 3600_000) return `${Math.floor(delta / 60_000)}m`;
  if (delta < DAY_MS) return `${Math.floor(delta / 3600_000)}h`;
  return `${Math.floor(delta / DAY_MS)}g`;
}

export function pruneRecords(
  records: BlackBoxRecord[],
  now = Date.now(),
  maxRecords = BLACKBOX_MAX_RECORDS,
  retentionMs = BLACKBOX_RETENTION_MS,
): BlackBoxRecord[] {
  const cutoff = now - retentionMs;
  const seen = new Set<string>();
  const sorted = [...records]
    .filter((record) => Number.isFinite(record.at) && record.at >= cutoff)
    .sort((a, b) => b.at - a.at);
  const result: BlackBoxRecord[] = [];
  for (const record of sorted) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    result.push(record);
    if (result.length >= maxRecords) break;
  }
  return result;
}

export function filterRecords(records: BlackBoxRecord[], filter: BlackBoxFilter): BlackBoxRecord[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const level = filter.level ?? "all";
  const kind = (filter.kind ?? "").trim();
  return records.filter((record) => {
    if (level !== "all" && record.level !== level) return false;
    if (kind && kind !== "all" && record.kind !== kind) return false;
    if (!query) return true;
    const haystack = [
      record.kind,
      kindLabel(record.kind),
      record.level,
      record.text,
      record.detail ?? "",
      record.threadTitle ?? "",
      record.threadId ?? "",
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });
}

export function computeStats(records: BlackBoxRecord[], now = Date.now()): BlackBoxStats {
  const dayAgo = now - DAY_MS;
  let last24h = 0;
  let errors24h = 0;
  let warns24h = 0;
  let oldestAt: number | null = null;
  let newestAt: number | null = null;
  const threads = new Set<string>();
  for (const record of records) {
    if (record.at >= dayAgo) {
      last24h += 1;
      if (record.level === "error") errors24h += 1;
      if (record.level === "warn") warns24h += 1;
    }
    if (oldestAt === null || record.at < oldestAt) oldestAt = record.at;
    if (newestAt === null || record.at > newestAt) newestAt = record.at;
    if (record.threadId) threads.add(record.threadId);
  }
  return {
    total: records.length,
    last24h,
    errors24h,
    warns24h,
    threads: threads.size,
    oldestAt,
    newestAt,
  };
}

export function kindCounts(records: BlackBoxRecord[]): { kind: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.kind, (counts.get(record.kind) ?? 0) + 1);
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

export function formatEventLine(record: BlackBoxRecord): string {
  const title = record.threadTitle || record.threadId?.slice(0, 8) || "sistema";
  const detail = record.detail ? ` · ${record.detail}` : "";
  return `${formatStamp(record.at)} [${levelTag(record.level)}] [${record.kind}] ${title} — ${record.text}${detail}`;
}

export function toJsonl(records: BlackBoxRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n");
}

export function formatReport(
  records: BlackBoxRecord[],
  stats = computeStats(records),
  policies: BlackBoxPolicies = {
    maxRecords: BLACKBOX_MAX_RECORDS,
    retentionDays: BLACKBOX_RETENTION_DAYS,
  },
): string {
  const lines: string[] = [];
  lines.push(`CLOUDROOM BLACK BOX // ${formatStamp(Date.now())}`);
  lines.push(
    `RECORD ${stats.total} · 24h ${stats.last24h} · errori ${stats.errors24h} · warn ${stats.warns24h} · thread ${stats.threads}`,
  );
  const oldest = stats.oldestAt ? formatStamp(stats.oldestAt) : "—";
  const newest = stats.newestAt ? formatStamp(stats.newestAt) : "—";
  lines.push(`FINESTRA ${oldest} -> ${newest} · retention ${policies.retentionDays}g · max ${policies.maxRecords}`);
  lines.push("");
  if (records.length === 0) {
    lines.push("Nessun evento registrato.");
    return lines.join("\n");
  }
  for (const record of records) lines.push(formatEventLine(record));
  return lines.join("\n");
}
