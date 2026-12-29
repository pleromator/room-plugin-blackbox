// Black Box — registratore di volo locale per Cloudroom: eventi persistiti, ricerca, RPC e CLI.
import { randomUUID } from "node:crypto";
import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  BLACKBOX_MAX_RECORDS,
  BLACKBOX_RETENTION_DAYS,
  BLACKBOX_RETENTION_MS,
  computeStats,
  filterRecords,
  formatEventLine,
  formatReport,
  formatStamp,
  pruneRecords,
  toJsonl,
  type BlackBoxLevel,
  type BlackBoxLevelFilter,
  type BlackBoxPolicies,
  type BlackBoxRecord,
  type BlackBoxSnapshot,
} from "./shared/format";

const recordSchema: z.ZodType<BlackBoxRecord> = z.object({
  id: z.string(),
  at: z.number(),
  kind: z.string(),
  level: z.enum(["info", "ok", "warn", "error"]),
  threadId: z.string().nullable(),
  threadTitle: z.string().nullable(),
  text: z.string(),
  detail: z.string().nullable(),
});

const statsSchema = z.object({
  total: z.number(),
  last24h: z.number(),
  errors24h: z.number(),
  warns24h: z.number(),
  threads: z.number(),
  oldestAt: z.number().nullable(),
  newestAt: z.number().nullable(),
});

const policiesSchema: z.ZodType<BlackBoxPolicies> = z.object({
  maxRecords: z.number(),
  retentionDays: z.number(),
});

export const snapshotSchema: z.ZodType<BlackBoxSnapshot> = z.object({
  at: z.number(),
  records: z.array(recordSchema),
  stats: statsSchema,
  policies: policiesSchema,
});

const filterInputSchema = z.object({
  query: z.string().optional(),
  level: z.enum(["all", "info", "ok", "warn", "error"]).optional(),
  kind: z.string().optional(),
  limit: z.number().int().min(1).max(BLACKBOX_MAX_RECORDS).optional(),
});

export const rpcContract = defineRpcContract({
  blackbox_get: {
    input: filterInputSchema,
    output: snapshotSchema,
  },
  blackbox_clear: {
    input: z.null(),
    output: z.object({ ok: z.literal(true) }),
  },
});

const RECORDS_KEY = "blackbox_records_v1";
const EVENT_CHANNEL = "blackbox:event";
const CLEARED_CHANNEL = "blackbox:cleared";
const POLICIES: BlackBoxPolicies = {
  maxRecords: BLACKBOX_MAX_RECORDS,
  retentionDays: BLACKBOX_RETENTION_DAYS,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortText(value: string | null | undefined, max = 180): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function threadTitle(thread: { id: string; title?: string | null; titleFallback?: string | null }): string {
  const title = (thread.title ?? "").trim();
  if (title.length > 0) return title;
  const fallback = (thread.titleFallback ?? "").trim();
  if (fallback.length > 0) return fallback;
  return thread.id.slice(0, 8);
}

function waitingLabel(waitingOn: { kind: string } | null | undefined): string {
  if (!waitingOn) return "";
  return waitingOn.kind;
}

export default async function plugin(room: RoomPluginApi) {
  let records: BlackBoxRecord[] = [];
  try {
    const stored = await room.storage.kv.get<unknown>(RECORDS_KEY);
    if (Array.isArray(stored)) {
      const parsed = stored
        .map((item) => recordSchema.safeParse(item))
        .filter((result): result is z.ZodSafeParseSuccess<BlackBoxRecord> => result.success)
        .map((result) => result.data);
      records = pruneRecords(parsed, Date.now());
    }
  } catch (error) {
    room.log.warn(`Black Box: storico non caricato: ${errorMessage(error)}`);
  }

  let persistChain: Promise<void> = Promise.resolve();
  const persist = () => {
    persistChain = persistChain
      .then(() => room.storage.kv.set(RECORDS_KEY, records))
      .catch((error: unknown) => room.log.warn(`Black Box: storico non salvato: ${errorMessage(error)}`));
    return persistChain;
  };

  const record = (input: Omit<BlackBoxRecord, "id" | "at">) => {
    const now = Date.now();
    const entry: BlackBoxRecord = {
      id: randomUUID().slice(0, 8),
      at: now,
      ...input,
      text: shortText(input.text, 220),
      detail: input.detail ? shortText(input.detail, 260) : null,
    };
    records = pruneRecords([entry, ...records], now, POLICIES.maxRecords, BLACKBOX_RETENTION_MS);
    room.realtime.publish(EVENT_CHANNEL, entry);
    void persist();
  };

  const clear = async () => {
    records = [];
    await persist();
    room.realtime.publish(CLEARED_CHANNEL, { at: Date.now() });
  };

  room.events.on("thread.created", ({ thread }) => {
    record({
      kind: "thread.created",
      level: "info",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Thread creato",
      detail: null,
    });
  });

  room.events.on("thread.active", ({ thread }) => {
    record({
      kind: "thread.active",
      level: "info",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Turno avviato",
      detail: null,
    });
  });

  room.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    record({
      kind: "thread.idle",
      level: "ok",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Turno concluso",
      detail: lastAssistantText ? shortText(lastAssistantText, 160) : null,
    });
  });

  room.events.on("thread.failed", ({ thread, error, errorInfo }) => {
    const category = errorInfo?.category ?? null;
    const detail = error ? shortText(error) : category ? `errore ${category}` : null;
    record({
      kind: "thread.failed",
      level: "error",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Turno fallito",
      detail,
    });
  });

  room.events.on("thread.archived", ({ thread }) => {
    record({
      kind: "thread.archived",
      level: "info",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Thread archiviato",
      detail: null,
    });
  });

  room.events.on("thread.unarchived", ({ thread }) => {
    record({
      kind: "thread.unarchived",
      level: "info",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Thread ripristinato",
      detail: null,
    });
  });

  room.events.on("thread.deleted", ({ thread }) => {
    record({
      kind: "thread.deleted",
      level: "warn",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Thread eliminato",
      detail: null,
    });
  });

  room.events.on("interaction.pending", ({ thread, interaction }) => {
    record({
      kind: "interaction.pending",
      level: "warn",
      threadId: thread.id,
      threadTitle: threadTitle(thread),
      text: "Input richiesto",
      detail: `interazione ${interaction.payload.kind}`,
    });
  });

  room.events.on("message.queued", ({ entry }) => {
    const waiting = waitingLabel(entry.waitingOn);
    record({
      kind: "message.queued",
      level: "info",
      threadId: entry.threadId,
      threadTitle: null,
      text: "Messaggio in coda",
      detail: [entry.model, waiting ? `attesa ${waiting}` : ""].filter(Boolean).join(" · "),
    });
  });

  room.events.on("message.dispatched", ({ entry }) => {
    record({
      kind: "message.dispatched",
      level: "info",
      threadId: entry.threadId,
      threadTitle: null,
      text: "Messaggio inviato",
      detail: entry.model,
    });
  });

  room.events.on("message.cancelled", ({ entry }) => {
    record({
      kind: "message.cancelled",
      level: "warn",
      threadId: entry.threadId,
      threadTitle: null,
      text: "Messaggio annullato",
      detail: entry.model,
    });
  });

  const snapshot = (input: {
    query?: string;
    level?: BlackBoxLevelFilter;
    kind?: string;
    limit?: number;
  }): BlackBoxSnapshot => {
    const filtered = filterRecords(records, {
      query: input.query,
      level: input.level,
      kind: input.kind,
    });
    const limited = typeof input.limit === "number" ? filtered.slice(0, input.limit) : filtered;
    const now = Date.now();
    return {
      at: now,
      records: limited,
      stats: computeStats(records, now),
      policies: POLICIES,
    };
  };

  room.rpc.register(rpcContract, {
    blackbox_get: (input) => snapshot(input ?? {}),
    blackbox_clear: async () => {
      await clear();
      return { ok: true as const };
    },
  });

  const help = [
    "Black Box — registratore di volo locale di Cloudroom",
    "",
    "Uso:",
    "  room-cli blackbox status [--json]",
    "  room-cli blackbox events [--limit N] [--level all|info|ok|warn|error] [--kind K] [--query Q] [--json]",
    "  room-cli blackbox search <testo> [--limit N] [--level ...] [--kind K] [--json]",
    "  room-cli blackbox export [--format log|json|jsonl] [--query Q] [--level ...] [--kind K] [--limit N]",
    "  room-cli blackbox clear [--json]",
    "",
    `Registra eventi thread, interazioni e coda messaggi. Retention ${BLACKBOX_RETENTION_DAYS} giorni, massimo ${BLACKBOX_MAX_RECORDS} record.`,
  ].join("\n");

  const parseLevel = (raw: string | undefined): BlackBoxLevelFilter | null => {
    const value = (raw ?? "all").toLowerCase();
    if (value === "all" || value === "info" || value === "ok" || value === "warn" || value === "error") return value;
    return null;
  };

  type ParsedOptions = {
    json: boolean;
    limit: number | null;
    level: BlackBoxLevelFilter;
    kind: string;
    query: string;
    format: "log" | "json" | "jsonl";
    positional: string[];
  };

  const parseOptions = (
    args: string[],
    defaultLimit: number | null,
    defaultFormat: "log" | "json" | "jsonl" = "log",
  ): { ok: true; options: ParsedOptions } | { ok: false; message: string } => {
    const options: ParsedOptions = {
      json: false,
      limit: defaultLimit,
      level: "all",
      kind: "",
      query: "",
      format: defaultFormat,
      positional: [],
    };
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index] ?? "";
      const next = () => args[++index] ?? "";
      if (token === "--json") {
        options.json = true;
        continue;
      }
      if (token === "--jsonl") {
        options.format = "jsonl";
        continue;
      }
      if (token === "--limit" || token.startsWith("--limit=")) {
        const raw = token === "--limit" ? next() : token.slice("--limit=".length);
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > BLACKBOX_MAX_RECORDS) {
          return { ok: false, message: `--limit richiede un intero tra 1 e ${BLACKBOX_MAX_RECORDS}` };
        }
        options.limit = parsed;
        continue;
      }
      if (token === "--level" || token.startsWith("--level=")) {
        const raw = token === "--level" ? next() : token.slice("--level=".length);
        const level = parseLevel(raw);
        if (!level) return { ok: false, message: `--level non valido: ${raw}` };
        options.level = level;
        continue;
      }
      if (token === "--kind" || token.startsWith("--kind=")) {
        options.kind = token === "--kind" ? next() : token.slice("--kind=".length);
        continue;
      }
      if (token === "--query" || token.startsWith("--query=")) {
        options.query = token === "--query" ? next() : token.slice("--query=".length);
        continue;
      }
      if (token === "--format" || token.startsWith("--format=")) {
        const raw = (token === "--format" ? next() : token.slice("--format=".length)).toLowerCase();
        if (raw !== "log" && raw !== "json" && raw !== "jsonl") {
          return { ok: false, message: `--format non valido: ${raw}` };
        }
        options.format = raw;
        continue;
      }
      if (token.startsWith("--")) return { ok: false, message: `Opzione sconosciuta: ${token}` };
      options.positional.push(token);
    }
    return { ok: true, options };
  };

  room.cli.register({
    name: "blackbox",
    summary: "Black Box: storico eventi Cloudroom ricercabile, export e clear",
    commands: [
      { name: "status", summary: "Riepilogo registratore e ultimi eventi", usage: "room-cli blackbox status [--json]" },
      {
        name: "events",
        summary: "Elenca gli eventi registrati",
        usage: "room-cli blackbox events [--limit N] [--level L] [--kind K] [--query Q] [--json]",
      },
      {
        name: "search",
        summary: "Cerca nel registratore",
        usage: "room-cli blackbox search <testo> [--limit N] [--json]",
      },
      {
        name: "export",
        summary: "Esporta gli eventi filtrati",
        usage: "room-cli blackbox export [--format log|json|jsonl] [filtri]",
      },
      { name: "clear", summary: "Svuota il registratore", usage: "room-cli blackbox clear [--json]" },
    ],
    async run(argv) {
      const wantsJson = argv.includes("--json");
      const fail = (message: string) => ({
        exitCode: 1,
        ...(wantsJson
          ? { stdout: JSON.stringify({ ok: false, error: { code: "invalid_value", message } }, null, 2) }
          : {}),
        stderr: `${message}\n`,
      });
      try {
        const [subcommand, ...rest] = argv;
        if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
          return { exitCode: 0, stdout: help };
        }
        if (subcommand === "status") {
          const parsed = parseOptions(rest, null);
          if (!parsed.ok) return fail(parsed.message);
          if (parsed.options.positional.length > 0) return fail(`Argomento sconosciuto: ${parsed.options.positional[0]}`);
          const current = snapshot({});
          if (parsed.options.json) return { exitCode: 0, stdout: JSON.stringify(current, null, 2) };
          const stats = current.stats;
          const lines = [
            `CLOUDROOM BLACK BOX // ${formatStamp(current.at)}`,
            `RECORD ${stats.total} · 24h ${stats.last24h} · errori24h ${stats.errors24h} · warn24h ${stats.warns24h} · thread ${stats.threads}`,
            `FINESTRA ${stats.oldestAt ? formatStamp(stats.oldestAt) : "—"} -> ${stats.newestAt ? formatStamp(stats.newestAt) : "—"}`,
            `POLICY max ${current.policies.maxRecords} · retention ${current.policies.retentionDays}g`,
            "",
            ...(current.records.length === 0
              ? ["Nessun evento registrato."]
              : current.records.slice(0, 12).map((entry) => formatEventLine(entry))),
          ];
          return { exitCode: 0, stdout: lines.join("\n") };
        }
        if (subcommand === "clear") {
          const parsed = parseOptions(rest, null);
          if (!parsed.ok) return fail(parsed.message);
          if (parsed.options.positional.length > 0) return fail(`Argomento sconosciuto: ${parsed.options.positional[0]}`);
          await clear();
          return {
            exitCode: 0,
            stdout: parsed.options.json ? JSON.stringify({ ok: true }, null, 2) : "Black Box svuotata.",
          };
        }
        if (subcommand === "events" || subcommand === "search" || subcommand === "export") {
          const defaultLimit = subcommand === "events" ? 30 : subcommand === "search" ? 50 : null;
          const parsed = parseOptions(rest, defaultLimit, subcommand === "events" || subcommand === "search" ? "log" : "log");
          if (!parsed.ok) return fail(parsed.message);
          const { options } = parsed;
          let query = options.query;
          if (subcommand === "search") {
            const text = [options.positional.join(" "), query].filter(Boolean).join(" ").trim();
            if (!text) return fail("search richiede un testo da cercare");
            query = text;
          } else if (options.positional.length > 0) {
            return fail(`Argomento sconosciuto: ${options.positional[0]}`);
          }
          const filtered = filterRecords(records, { query, level: options.level, kind: options.kind });
          const limited = options.limit ? filtered.slice(0, options.limit) : filtered;
          if (subcommand === "export") {
            if (options.json && options.format === "log") options.format = "json";
            if (options.format === "json") return { exitCode: 0, stdout: JSON.stringify(limited, null, 2) };
            if (options.format === "jsonl") return { exitCode: 0, stdout: toJsonl(limited) };
            return { exitCode: 0, stdout: formatReport(limited, computeStats(limited), POLICIES) };
          }
          if (options.json) return { exitCode: 0, stdout: JSON.stringify(limited, null, 2) };
          if (limited.length === 0) return { exitCode: 0, stdout: "Nessun evento trovato." };
          return { exitCode: 0, stdout: limited.map((entry) => formatEventLine(entry)).join("\n") };
        }
        return fail(`Sottocomando sconosciuto: ${subcommand}. Prova: room-cli blackbox help`);
      } catch (error) {
        return fail(errorMessage(error));
      }
    },
  });

  room.onDispose(() => {
    room.log.info("Black Box in standby");
  });
}
