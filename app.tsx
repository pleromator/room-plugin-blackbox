// Black Box — registratore di volo in stile terminale ambra/rosso.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  definePluginApp,
  experimental_copyToClipboard,
  experimental_saveFile,
  useRealtime,
  useRoomNavigate,
  useRpc,
} from "@cloudroom-dev/plugin-sdk/app";
import type { rpcContract } from "./server";
import {
  BLACKBOX_MAX_RECORDS,
  BLACKBOX_RETENTION_DAYS,
  BLACKBOX_RETENTION_MS,
  computeStats,
  filterRecords,
  formatAge,
  formatClock,
  formatDay,
  formatReport,
  formatStamp,
  kindCounts,
  kindLabel,
  levelTag,
  pruneRecords,
  type BlackBoxLevel,
  type BlackBoxLevelFilter,
  type BlackBoxRecord,
  type BlackBoxSnapshot,
} from "./shared/format";
import { UI as C, UI_CSS, TermButton, PanelHeader, PluginHeader, Banner, HeroMetric, Sparkline, SegmentedBar, EmptyState, ErrorBox, LoadLine, StatusStrip, ShortcutHelp, useHotkeys, useBootOnce } from "./shared/ui";

function levelColor(level: BlackBoxLevel): string {
  if (level === "error") return C.error;
  if (level === "warn") return C.warn;
  if (level === "ok") return C.ok;
  return C.dim;
}

function BlackBoxPage() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useRoomNavigate();
  const [snapshot, setSnapshot] = useState<BlackBoxSnapshot | null>(null);
  const [records, setRecords] = useState<BlackBoxRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<BlackBoxLevelFilter>("all");
  const [kind, setKind] = useState("all");
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [tapeMoving, setTapeMoving] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastEventRef = useRef<string | null>(null);
  const boot = useBootOnce();

  const load = useCallback(async () => {
    try {
      setRefreshing(true);
      const next = await rpc.call("blackbox_get", {});
      setSnapshot(next);
      setRecords(next.records);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 3000);
    return () => clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 3200);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  useRealtime("blackbox:event", (payload) => {
    const entry = payload as BlackBoxRecord;
    setRecords((previous) =>
      pruneRecords(
        [entry, ...previous.filter((item) => item.id !== entry.id)],
        Date.now(),
        BLACKBOX_MAX_RECORDS,
        BLACKBOX_RETENTION_MS,
      ),
    );
  });

  useRealtime("blackbox:cleared", () => setRecords([]));

  useEffect(() => {
    const firstId = records[0]?.id ?? null;
    if (lastEventRef.current === firstId) return;
    if (lastEventRef.current !== null && firstId !== null) setTapeMoving(true);
    lastEventRef.current = firstId;
  }, [records]);

  useEffect(() => {
    if (!tapeMoving) return;
    const timer = setTimeout(() => setTapeMoving(false), 950);
    return () => clearTimeout(timer);
  }, [tapeMoving]);

  const stats = useMemo(() => computeStats(records, now), [records, now]);
  const filtered = useMemo(
    () => filterRecords(records, { query, level, kind }),
    [records, query, level, kind],
  );
  const kinds = useMemo(() => kindCounts(records), [records]);
  const levelCounts = useMemo(() => {
    const counts = { all: records.length, info: 0, ok: 0, warn: 0, error: 0 };
    for (const entry of records) counts[entry.level] += 1;
    return counts;
  }, [records]);
  const report = useMemo(
    () => formatReport(filtered, computeStats(filtered, now), snapshot?.policies),
    [filtered, now, snapshot],
  );
  const activeFilter = query.trim().length > 0 || level !== "all" || kind !== "all";
  const eventSeries = useMemo(() => {
    const hour = 3600_000;
    const start = Math.floor(now / hour) * hour - 23 * hour;
    const buckets = Array.from({ length: 24 }, () => 0);
    for (const entry of records) {
      const index = Math.floor((entry.at - start) / hour);
      if (index >= 0 && index < 24) buckets[index] += 1;
    }
    return buckets;
  }, [records, now]);
  const errorRate = stats.last24h > 0 ? (stats.errors24h / stats.last24h) * 100 : 0;
  const tapeEvents = records.slice(0, 3);

  const copyReport = async () => {
    const ok = await experimental_copyToClipboard({
      text: report.length > 0 ? report : formatReport(filtered, computeStats(filtered)),
    });
    setFlash(ok ? "Report copiato negli appunti." : "Copia non riuscita.");
  };

  const copyError = async () => {
    if (!error) return;
    const ok = await experimental_copyToClipboard({ text: error });
    setFlash(ok ? "Errore copiato negli appunti." : "Copia non riuscita.");
  };

  const downloadReport = async () => {
    const result = await experimental_saveFile({
      fileName: `blackbox-${formatDay(now)}-${formatClock(now).replaceAll(":", "")}.log`,
      blob: new Blob([report], { type: "text/plain;charset=utf-8" }),
    });
    setFlash(result === "started" ? "Registrato .log." : "Salvataggio non riuscito.");
  };

  const clearRecorder = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    try {
      await rpc.call("blackbox_clear", null);
      setRecords([]);
      setFlash("Registratore svuotato.");
    } catch (err) {
      setFlash(err instanceof Error ? err.message : "Pulizia non riuscita.");
    }
  };

  const statusColor = error ? C.error : loading ? C.warn : C.ok;
  const levelFilters: { id: BlackBoxLevelFilter; label: string }[] = [
    { id: "all", label: "Tutti" },
    { id: "info", label: "Info" },
    { id: "ok", label: "Ok" },
    { id: "warn", label: "Warn" },
    { id: "error", label: "Err" },
  ];
  const latest = records[0] ?? null;

  useHotkeys({
    onRefresh: () => {
      if (!refreshing) void load();
    },
    onSearch: () => searchRef.current?.focus(),
    onEscape: () => {
      setShowHelp(false);
      setQuery("");
      setLevel("all");
      setKind("all");
    },
    onHelp: () => setShowHelp((value) => !value),
  });

  return (
    <div className="hx-root h-full min-h-0 flex-1 overflow-y-auto font-mono" style={{ background: C.bg, color: C.ink }}>
      <style>{UI_CSS}</style>
      <div className={`${boot ? "hx-boot " : ""}mx-auto w-full max-w-6xl px-4 pb-12 pt-4 md:px-6`}>
        <PluginHeader
          eyebrow="// cloudroom flight recorder · nastro locale"
          title="Black Box"
          subtitle="Ogni evento resta scritto. Cerca, ricostruisci, esporta."
          clock={formatClock(now)}
          statusColor={records.length > 0 ? C.error : statusColor}
          statusPulse={!(loading || error || records.length === 0)}
          statusLabel={error ? "degradato" : loading ? "boot" : "rec"}
          statusMeta={latest ? `ultimo ${formatAge(latest.at, now)} fa` : "nessun evento"}
          actions={
            <>
              <TermButton onClick={() => void load()} disabled={refreshing}>
                {refreshing ? "Leggo…" : "Aggiorna"}
              </TermButton>
              <TermButton onClick={() => void copyReport()} disabled={records.length === 0}>
                Copia
              </TermButton>
              <TermButton onClick={() => void downloadReport()} disabled={records.length === 0}>
                Esporta .log
              </TermButton>
              <TermButton onClick={() => void clearRecorder()} disabled={records.length === 0}>
                {confirmClear ? "Conferma?" : "Svuota"}
              </TermButton>
            </>
          }
        />

        <StatusStrip
          items={[
            `ultimo ${latest ? `${formatAge(latest.at, now)} fa` : "—"}`,
            `retention ${snapshot?.policies.retentionDays ?? BLACKBOX_RETENTION_DAYS}g`,
            `cap ${snapshot?.policies.maxRecords ?? BLACKBOX_MAX_RECORDS}`,
            "archivio locale",
          ]}
          warnings={0}
          busy={refreshing ? "leggo il nastro…" : null}
        />
        <ShortcutHelp
          open={showHelp}
          items={["r aggiorna", "/ cerca", "esc azzera filtri", "? chiudi"]}
        />

        {error ? (
          <ErrorBox
            className="mt-4"
            title="Black Box non raggiungibile"
            detail={error}
            actions={
              <>
                <TermButton onClick={() => void load()}>Riprova</TermButton>
                <TermButton onClick={() => void copyError()}>Copia errore</TermButton>
              </>
            }
          />
        ) : null}

        {flash ? (
          <Banner tone="ok" className="mt-4">
            {flash}
          </Banner>
        ) : null}

        {loading && !snapshot ? (
          <div className="mt-4">
            <LoadLine label="carico il nastro…" />
          </div>
        ) : null}

        <section className="hx-hero-grid" aria-label="Panoramica">
          <HeroMetric
            kicker="record registrati · nastro locale"
            value={String(stats.total)}
            unit={stats.total === 1 ? "evento" : "eventi"}
            tone={stats.errors24h > 0 ? C.warn : C.ink}
            tag={stats.errors24h > 0 ? `${stats.errors24h} errori 24h` : "nessun errore 24h"}
            tagColor={stats.errors24h > 0 ? C.error : C.ok}
            sub={
              <>
                {stats.threads} thread distinti · max {snapshot?.policies.maxRecords ?? BLACKBOX_MAX_RECORDS} record · retention{" "}
                {snapshot?.policies.retentionDays ?? BLACKBOX_RETENTION_DAYS} giorni ·{" "}
                <span style={{ color: C.warn }}>{stats.warns24h} avvisi</span>
              </>
            }
          >
            <Sparkline
              values={eventSeries}
              color={stats.errors24h > 0 ? C.warn : C.ink}
              height={112}
              ariaLabel="Eventi Black Box nelle ultime 24 ore"
              footLeft={`ultime 24h · ${stats.last24h} eventi · ${stats.errors24h} errori`}
            />
          </HeroMetric>

          <aside className="hx-aside" aria-label="Stato rapido">
            <div className="grid grid-cols-[78px_1fr_auto] items-center gap-2.5 border-b px-0 py-2.5" style={{ borderColor: C.lineSoft }}>
              <div className="text-[9px] uppercase tracking-[0.16em]" style={{ color: C.dim }}>24h</div>
              <div key={stats.last24h} className="hx-change text-[14px] font-bold tabular-nums" style={{ color: C.ink }}>
                {stats.last24h}
              </div>
              <div className="text-right text-[9px] uppercase tracking-[0.08em]" style={{ color: C.faint }}>
                ultimi eventi
              </div>
            </div>
            <div className="grid grid-cols-[78px_1fr_auto] items-center gap-2.5 border-b px-0 py-2.5" style={{ borderColor: C.lineSoft }}>
              <div className="text-[9px] uppercase tracking-[0.16em]" style={{ color: C.dim }}>errori 24h</div>
              <div className="min-w-0">
                <div key={stats.errors24h} className="hx-change text-[14px] font-bold tabular-nums" style={{ color: stats.errors24h > 0 ? C.error : C.ok }}>
                  {stats.errors24h}
                </div>
                <SegmentedBar
                  className="mt-1"
                  percent={errorRate}
                  color={stats.errors24h > 0 ? C.error : C.ok}
                  threshold={null}
                  height={6}
                  segments={20}
                />
              </div>
              <div className="text-right text-[9px] uppercase tracking-[0.08em]" style={{ color: stats.errors24h > 0 ? C.error : C.ok }}>
                {stats.errors24h > 0 ? "da controllare" : "pulito"}
              </div>
            </div>
            <div className="grid grid-cols-[78px_1fr_auto] items-center gap-2.5 border-b px-0 py-2.5" style={{ borderColor: C.lineSoft }}>
              <div className="text-[9px] uppercase tracking-[0.16em]" style={{ color: C.dim }}>avvisi 24h</div>
              <div key={stats.warns24h} className="hx-change text-[14px] font-bold tabular-nums" style={{ color: stats.warns24h > 0 ? C.warn : C.ok }}>
                {stats.warns24h}
              </div>
              <div className="text-right text-[9px] uppercase tracking-[0.08em]" style={{ color: C.faint }}>
                input · eliminati
              </div>
            </div>
            <div className="grid grid-cols-[78px_1fr_auto] items-center gap-2.5 border-b px-0 py-2.5" style={{ borderColor: C.lineSoft }}>
              <div className="text-[9px] uppercase tracking-[0.16em]" style={{ color: C.dim }}>thread</div>
              <div key={stats.threads} className="hx-change text-[14px] font-bold tabular-nums" style={{ color: C.ink }}>
                {stats.threads}
              </div>
              <div className="text-right text-[9px] uppercase tracking-[0.08em]" style={{ color: C.faint }}>
                distinti
              </div>
            </div>
          </aside>
        </section>

        <section className="hx-section mt-4">
          <PanelHeader
            title="filtro nastro"
            count={`${filtered.length}/${records.length}`}
            action={
              activeFilter ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setLevel("all");
                    setKind("all");
                  }}
                  className="text-[9px] uppercase tracking-[0.14em] underline-offset-2 hover:underline"
                  style={{ color: C.dim }}
                >
                  azzera filtri
                </button>
              ) : null
            }
          />
          <div className="space-y-3 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[9px] uppercase tracking-[0.18em]" style={{ color: C.faint }}>
                ricerca
              </span>
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="thread, errore, messaggio, kind…"
                className="hx-input min-w-[220px] flex-1 px-2.5 py-1.5 text-[11px]"
                spellCheck={false}
                autoComplete="off"
              />
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value)}
                className="hx-select px-2.5 py-1.5 text-[11px]"
              >
                <option value="all">tutti i tipi</option>
                {kinds.map((entry) => (
                  <option key={entry.kind} value={entry.kind}>
                    {kindLabel(entry.kind)} ({entry.count})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {levelFilters.map((entry) => {
                const selected = level === entry.id;
                const tone = entry.id === "all" ? C.ink : levelColor(entry.id);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setLevel(entry.id)}
                    className="hx-btn px-2.5 py-1 text-[9px] uppercase tracking-[0.14em]"
                    style={
                      selected
                        ? { borderColor: tone, color: tone, background: "rgba(255,193,77,.1)" }
                        : undefined
                    }
                  >
                    {entry.label} {levelCounts[entry.id]}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <section className="hx-section mt-4">
          <PanelHeader
            title="registro · nastro"
            count={activeFilter ? `${filtered.length} filtrati` : `${records.length} totali`}
            action={
              <span className="text-[9px] uppercase tracking-[0.14em]" style={{ color: C.faint }}>
                {now ? `ora ${formatClock(now)}` : ""}
              </span>
            }
          />

          <div className="flex items-center gap-3 border-b px-0 py-2.5" style={{ borderColor: C.lineSoft }}>
            <div className={`hx-reel ${tapeMoving ? "hx-reel-spin" : ""}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="hx-timecode">
                  {formatClock(now)}:{String(Math.floor(now / 10) % 100).padStart(2, "0")}
                </span>
                <span className="flex items-center gap-2 text-[9px] uppercase tracking-[0.14em]" style={{ color: C.faint }}>
                  <span
                    aria-hidden="true"
                    className={`inline-block ${records.length > 0 && !loading && !error ? "hx-pulse" : ""}`}
                    style={{
                      width: 6,
                      height: 6,
                      background: records.length > 0 && !error ? C.error : C.faint,
                      boxShadow: records.length > 0 && !error ? `0 0 8px ${C.error}` : "none",
                    }}
                  />
                  rec · {records.length > 0 ? "attivo" : "vuoto"} · tape 001 local
                </span>
              </div>
              <div className="mt-1.5 space-y-1">
                {tapeEvents.length === 0 ? (
                  <div className="truncate text-[9px]" style={{ color: C.faint }}>
                    nastro in attesa del primo evento…
                  </div>
                ) : (
                  tapeEvents.map((entry, index) => (
                    <div key={entry.id}>
                      <div
                        className="truncate text-[9px]"
                        style={{ color: index === 0 ? C.ink : index === 1 ? C.dim : C.faint }}
                      >
                        [{levelTag(entry.level)}] [{entry.kind}] {entry.text}
                        {entry.threadTitle ? ` · ${entry.threadTitle}` : ""}
                      </div>
                      {index < tapeEvents.length - 1 ? <div className="hx-tape-line mt-1" /> : null}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {loading && records.length === 0 ? (
            <div className="py-3">
              <LoadLine label="carico il nastro…" />
            </div>
          ) : filtered.length === 0 ? (
            records.length === 0 ? (
              <EmptyState
                title="NASTRO VUOTO"
                message="Nessun evento registrato. Il nastro parte dai prossimi eventi Cloudroom."
                command="room-cli blackbox events"
                action={<TermButton onClick={() => void load()} disabled={refreshing}>Aggiorna</TermButton>}
              />
            ) : (
              <EmptyState
                title="NESSUN MATCH"
                message="Nessun evento corrisponde ai filtri attivi."
                action={
                  <TermButton
                    onClick={() => {
                      setQuery("");
                      setLevel("all");
                      setKind("all");
                    }}
                  >
                    Azzera filtri
                  </TermButton>
                }
              />
            )
          ) : (
            <div>
              {filtered.map((entry) => {
                const tone = levelColor(entry.level);
                const title = entry.threadTitle || (entry.threadId ? entry.threadId.slice(0, 8) : "sistema");
                const canOpen = Boolean(entry.threadId);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    disabled={!canOpen}
                    onClick={() => {
                      if (entry.threadId) navigate.toThread(entry.threadId);
                    }}
                    title={canOpen ? `Apri thread ${title}` : entry.text}
                    className={`hx-row flex w-full items-start gap-3 border-b px-0 py-2.5 text-left ${
                      canOpen ? "cursor-pointer" : "cursor-default"
                    }`}
                    style={{ borderColor: C.lineSoft, borderLeft: `2px solid ${tone}` }}
                  >
                    <span className="mt-0.5 shrink-0 text-[11px] tabular-nums" style={{ color: C.dim }}>
                      {formatClock(entry.at)}
                    </span>
                    <span
                      className="mt-0.5 w-10 shrink-0 text-[9px] font-bold uppercase tracking-[0.12em]"
                      style={{ color: tone }}
                    >
                      {levelTag(entry.level)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[11px] font-semibold" style={{ color: C.ink }}>
                          {entry.text}
                        </span>
                        <span className="text-[9px] uppercase tracking-[0.12em]" style={{ color: C.faint }}>
                          {entry.kind}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-[11px]" style={{ color: C.dim }}>
                        {title}
                        {entry.detail ? ` · ${entry.detail}` : ""}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[9px] uppercase tracking-[0.16em]" style={{ color: C.faint }}>
          <span>
            retention {snapshot?.policies.retentionDays ?? BLACKBOX_RETENTION_DAYS}g · cap{" "}
            {snapshot?.policies.maxRecords ?? BLACKBOX_MAX_RECORDS} · archivio locale
          </span>
          <span>
            finestra{" "}
            {stats.oldestAt || stats.newestAt
              ? `${stats.oldestAt ? formatStamp(stats.oldestAt) : "—"} → ${stats.newestAt ? formatStamp(stats.newestAt) : "—"}`
              : "vuota"}
            {" · "}r aggiorna · / cerca · ? help
          </span>
        </footer>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "blackbox",
    title: "Black Box",
    icon: "Archive",
    path: "blackbox",
    component: BlackBoxPage,
  });
});
