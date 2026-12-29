import test from "node:test";
import assert from "node:assert/strict";
import {
  BLACKBOX_MAX_RECORDS,
  computeStats,
  filterRecords,
  formatEventLine,
  formatReport,
  kindCounts,
  levelTag,
  pruneRecords,
  toJsonl,
  type BlackBoxRecord,
} from "../shared/format.ts";

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const HOUR = 3600_000;

function rec(partial: Partial<BlackBoxRecord> & { id: string; at: number }): BlackBoxRecord {
  return {
    kind: "thread.active",
    level: "info",
    threadId: "thread-1",
    threadTitle: "Thread uno",
    text: "Turno avviato",
    detail: null,
    ...partial,
  };
}

test("pruneRecords ordina, deduplica, taglia e scarta i vecchi", () => {
  const records = [
    rec({ id: "a", at: NOW - 10 * 24 * HOUR }),
    rec({ id: "b", at: NOW - HOUR }),
    rec({ id: "c", at: NOW - 2 * HOUR }),
    rec({ id: "b", at: NOW - HOUR }),
  ];
  const pruned = pruneRecords(records, NOW);
  assert.deepEqual(
    pruned.map((item) => item.id),
    ["b", "c"],
  );
  assert.equal(pruneRecords(records, NOW, 1).length, 1);
  assert.equal(pruneRecords(records, NOW, 1)[0]?.id, "b");
});

test("pruneRecords rispetta il cap massimo", () => {
  const records = Array.from({ length: BLACKBOX_MAX_RECORDS + 20 }, (_, index) =>
    rec({ id: `r-${index}`, at: NOW - index * 1000 }),
  );
  const pruned = pruneRecords(records, NOW);
  assert.equal(pruned.length, BLACKBOX_MAX_RECORDS);
  assert.equal(pruned[0]?.id, "r-0");
});

test("filterRecords cerca in testo, titolo, dettaglio e filtra livello/tipo", () => {
  const records = [
    rec({ id: "1", at: NOW, text: "Turno fallito", level: "error", kind: "thread.failed", detail: "rate limit" }),
    rec({ id: "2", at: NOW - 1000, text: "Messaggio in coda", level: "warn", kind: "message.queued", threadTitle: "Deploy" }),
    rec({ id: "3", at: NOW - 2000, text: "Turno concluso", level: "ok", kind: "thread.idle", detail: "Fatto" }),
  ];
  assert.equal(filterRecords(records, { query: "RATE" }).length, 1);
  assert.equal(filterRecords(records, { query: "deploy" })[0]?.id, "2");
  assert.equal(filterRecords(records, { level: "warn" }).length, 1);
  assert.equal(filterRecords(records, { kind: "thread.idle" }).length, 1);
  assert.equal(filterRecords(records, { query: "turno", level: "ok" })[0]?.id, "3");
  assert.equal(filterRecords(records, { query: "inesistente" }).length, 0);
  assert.equal(filterRecords(records, {}).length, 3);
});

test("computeStats calcola finestra 24h e thread distinti", () => {
  const records = [
    rec({ id: "1", at: NOW - HOUR, level: "error", threadId: "t1" }),
    rec({ id: "2", at: NOW - 2 * HOUR, level: "warn", threadId: "t2" }),
    rec({ id: "3", at: NOW - 30 * HOUR, level: "error", threadId: "t2" }),
    rec({ id: "4", at: NOW - 3 * HOUR, level: "ok", threadId: null }),
  ];
  const stats = computeStats(records, NOW);
  assert.equal(stats.total, 4);
  assert.equal(stats.last24h, 3);
  assert.equal(stats.errors24h, 1);
  assert.equal(stats.warns24h, 1);
  assert.equal(stats.threads, 2);
  assert.equal(stats.newestAt, NOW - HOUR);
  assert.equal(stats.oldestAt, NOW - 30 * HOUR);
});

test("format ed export producono righe leggibili e JSONL valido", () => {
  const records = [
    rec({ id: "1", at: NOW, level: "error", kind: "thread.failed", text: "Turno fallito", detail: "boom" }),
  ];
  assert.equal(levelTag("error"), "ERR");
  assert.equal(levelTag("warn"), "WARN");
  assert.equal(levelTag("ok"), "OK");
  assert.equal(levelTag("info"), "INFO");
  const line = formatEventLine(records[0]!);
  assert.match(line, /\[ERR\] \[thread\.failed\] Thread uno — Turno fallito · boom/);
  const report = formatReport(records, computeStats(records, NOW));
  assert.match(report, /CLOUDROOM BLACK BOX/);
  assert.match(report, /RECORD 1 · 24h 1 · errori 1/);
  const parsed = JSON.parse(toJsonl(records));
  assert.equal(parsed.id, "1");
  assert.equal(kindCounts(records)[0]?.kind, "thread.failed");
});
