"use client";
// Map history bar (lazy chunk of /map/[symbol], opened with "History" or by a shared /at or /replay URL): pick a stored
// hour of the last days and the chart shows that hour's map at its own mark; replay a price move over a start map
// (lib/data/replay.ts) with the levels it passed faded and the running totals; share the URL of what is on screen
// (lib/data/historyUrl.ts; its link card renders the same state). Reduce motion: no animation, a Before / After switch.
// It draws nothing on the chart itself: it hands the parent the map, mark and overlay to show (onFrame).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MarketMap } from "@kroklabs/core/map/schema";
import { biggestMove, daysBetween, hourFloor, mapAt, pricePath, rowAt, utcDay, type HistoryRow, type PathPoint } from "@/lib/data/history";
import { historyReader, loadReplay, rowsFor } from "@/lib/data/fetchHistory";
import { frameAt, replayFrames, replaySummary, replayWindow, type ReplayFrame, type ReplaySummary } from "@/lib/data/replay";
import { fmtDay, fmtWhenLabel, historyPath, type HistoryView } from "@/lib/data/historyUrl";
import { fmtPrice, fmtUsd } from "@/lib/format";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { useCopy } from "@/components/ui/hooks";
import { Button } from "@/components/ui/Button";
import { Segmented, Tile } from "@/components/ui/primitives";
import InfoPopover, { WarnLine } from "@/components/ui/InfoPopover";
import { ArrowDown, ArrowUp, Check, Copy, Flame, Pause, Play, Reset } from "@/components/ui/icons";

/** What the chart shows instead of the live map. */
export interface HistoryFrame {
  map: MarketMap;
  mark: number;
  label: string;
  /** Replay: the window stays on the start; the stretch the path covered. */
  center?: number;
  swept?: { start: number; lo: number; hi: number } | null;
}

interface Props {
  symbol: string;
  initial: HistoryView;
  onFrame: (f: HistoryFrame | null) => void;
  onWin: (w: number) => void;
  onClose: () => void;
}

const DAYS = 7;
const PLAY_MS = 6000;
const SPANS = [3, 12, 24] as const;
const H = 3_600_000;
const signedPct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;
const c = (n: number) => fmtUsd(n, { compact: true });

interface Replay { from: number; to: number; map: MarketMap; rows: HistoryRow[]; frames: ReplayFrame[]; summary: ReplaySummary }

export default function MapHistory({ symbol, initial, onFrame, onWin, onClose }: Props) {
  const reader = useMemo(() => historyReader(), []);
  const reduced = useReducedMotion();
  const [days, setDays] = useState<string[] | null>(null);
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [day, setDay] = useState<string | null>(initial.kind === "at" ? utcDay(initial.at) : initial.kind === "replay" ? utcDay(initial.from) : null);
  const [maps, setMaps] = useState<MarketMap[] | null | "missing">(null);
  const [hour, setHour] = useState<number | null>(initial.kind === "at" ? new Date(initial.at).getUTCHours() : null);
  const [span, setSpan] = useState<(typeof SPANS)[number]>(12);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [progress, setProgress] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [copied, copy] = useCopy();
  const pendingReplay = useRef<HistoryView | null>(initial.kind === "replay" ? initial : null);

  // 1. which days exist (index, else the last 7 UTC days), and their rows (price path, open interest, preset)
  useEffect(() => {
    let off = false;
    setError(null);
    (async () => {
      const idx = await reader.index();
      const fallback = daysBetween(Date.now() - (DAYS - 1) * 86_400_000, Date.now());
      const mapDays = (idx?.markets[symbol]?.maps ?? fallback).slice(-DAYS);
      const rowDays = (idx?.markets[symbol]?.rows ?? fallback).slice(-DAYS);
      const r = await rowsFor(reader, symbol, rowDays);
      if (off) return;
      if (!r.length && !idx) setError("unavailable");
      setDays(mapDays);
      setRows(r);
      setDay((d) => d ?? mapDays[mapDays.length - 1] ?? null);
    })().catch(() => !off && setError("unavailable"));
    return () => {
      off = true;
    };
  }, [reader, symbol, attempt]);

  // 2. the hourly maps of the chosen day
  useEffect(() => {
    if (!day) return;
    let off = false;
    setMaps(null);
    reader
      .maps(symbol, day)
      .then((d) => !off && setMaps(d && d.maps.length ? d.maps : "missing"))
      .catch(() => !off && setMaps("missing"));
    return () => {
      off = true;
    };
  }, [reader, symbol, day, attempt]);

  const dayMaps = Array.isArray(maps) ? maps : [];
  const hours = dayMaps.map((m) => new Date(m.generatedAt).getUTCHours());
  const shownHour = hour !== null && hours.length ? hours.reduce((a, b) => (Math.abs(b - hour) < Math.abs(a - hour) ? b : a)) : hours[hours.length - 1] ?? null;
  const current = shownHour !== null && day ? mapAt(dayMaps, Date.parse(`${day}T00:00:00Z`) + shownHour * H) : null;

  // 3. the chosen hour on the chart (not during a replay)
  useEffect(() => {
    if (replay || !current) return;
    onFrame({ map: current, mark: current.mark, label: fmtWhenLabel(Date.parse(current.generatedAt)) });
  }, [replay, current, onFrame]);

  const startReplay = useCallback(
    async (from: number, to: number) => {
      setPlaying(false);
      const r = await loadReplay(reader, symbol, from, to).catch(() => null);
      if (!r) {
        setError("replay");
        return;
      }
      const frames = replayFrames(r.map, pricePath(r.rows, Date.parse(r.map.generatedAt), to));
      const summary = replaySummary(frames, r.rows);
      if (!summary || frames.length < 2) {
        setError("replay");
        return;
      }
      setError(null);
      setDay(utcDay(Date.parse(r.map.generatedAt)));
      setHour(new Date(r.map.generatedAt).getUTCHours());
      onWin(replayWindow(summary.startMark, summary.lo, summary.hi));
      setReplay({ from: hourFloor(Date.parse(r.map.generatedAt)), to, map: r.map, rows: r.rows, frames, summary });
      setProgress(reduced ? 1 : 0);
      setPlaying(!reduced);
    },
    [reader, symbol, onWin, reduced],
  );

  // a shared /replay URL starts its replay once
  useEffect(() => {
    const v = pendingReplay.current;
    if (v?.kind !== "replay") return;
    pendingReplay.current = null;
    void startReplay(v.from, v.to);
  }, [startReplay]);

  // 4. play: progress runs 0 -> 1 in PLAY_MS; the chart gets a new frame only when the path reaches its next point
  useEffect(() => {
    if (!playing || !replay) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      setProgress((p) => {
        const n = Math.min(1, p + dt / PLAY_MS);
        if (n >= 1) setPlaying(false);
        return n;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, replay]);

  const frame = replay ? frameAt(replay.frames, progress) : null;
  useEffect(() => {
    if (!replay || !frame) return;
    const start = replay.summary.startMark;
    onFrame({ map: replay.map, mark: frame.mark, label: fmtWhenLabel(frame.t), center: start, swept: { start, lo: frame.lo, hi: frame.hi } });
  }, [replay, frame, onFrame]);

  const view: HistoryView = replay
    ? { kind: "replay", from: replay.from, to: replay.to }
    : current
      ? { kind: "at", at: hourFloor(Date.parse(current.generatedAt)) }
      : initial;
  const path = historyPath(symbol, view);
  // the address bar follows what is on screen (debounced: replaceState is rate-limited by browsers)
  useEffect(() => {
    const id = setTimeout(() => {
      if (window.location.pathname !== path) window.history.replaceState(window.history.state, "", path);
    }, 400);
    return () => clearTimeout(id);
  }, [path]);

  const move = useMemo(() => (rows ? biggestMove(rows) : null), [rows]);
  const now = () => {
    window.history.replaceState(window.history.state, "", `/map/${symbol}`);
    onFrame(null);
    onClose();
  };
  const back = () => {
    setReplay(null);
    setPlaying(false);
  };
  const dayRows = useMemo(() => {
    if (!rows || !day) return [];
    const t0 = Date.parse(`${day}T00:00:00Z`);
    return pricePath(rows, t0, t0 + 24 * H);
  }, [rows, day]);

  if (error === "unavailable")
    return (
      <div className="flex flex-wrap items-center gap-3" data-testid="map-history">
        <WarnLine>Could not read the map history. Older maps may be missing.</WarnLine>
        <Button size="sm" onClick={() => setAttempt((a) => a + 1)}>
          <Reset size={14} /> Retry
        </Button>
        <Button size="sm" variant="ghost" onClick={now}>
          Now
        </Button>
      </div>
    );

  const lastRowT = rows?.length ? Date.parse(rows[rows.length - 1].t) : Date.now();
  return (
    <div className="flex flex-col gap-3" data-testid="map-history">
      <div className="flex flex-wrap items-center gap-2">
        {days && days.length > 0 && (
          <div className="max-w-full overflow-x-auto">
            <Segmented
              mode="pressed"
              label="Day"
              value={day ?? ""}
              options={days.map((d) => ({ value: d, label: fmtDay(Date.parse(`${d}T00:00:00Z`)) }))}
              onChange={(d) => {
                back();
                setDay(d);
              }}
              itemClassName="num whitespace-nowrap"
            />
          </div>
        )}
        {move && (
          <Button size="sm" onClick={() => void startReplay(hourFloor(move.from), Math.ceil(move.to / 60_000) * 60_000)} data-testid="replay-preset">
            <Flame size={14} />
            <span className="num">
              {fmtDay(move.from)} {move.pct < 0 ? "drop" : "rise"} {signedPct(move.pct)}
            </span>
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" onClick={() => copy(window.location.origin + path)} aria-label="Copy a link to this view">
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Share"}
          </Button>
          <Button size="sm" variant="ghost" onClick={now}>
            Now
          </Button>
        </div>
      </div>

      {!replay && (
        <div className="flex flex-col gap-2">
          {maps === "missing" ? (
            <WarnLine>No stored maps for {day ? fmtDay(Date.parse(`${day}T00:00:00Z`)) : "this day"}.</WarnLine>
          ) : (
            <Scrubber
              points={dayRows}
              t0={day ? Date.parse(`${day}T00:00:00Z`) : 0}
              t1={day ? Date.parse(`${day}T00:00:00Z`) + 24 * H : 1}
              handle={current ? Date.parse(current.generatedAt) : null}
              hours={hours}
              value={shownHour}
              onHour={setHour}
              label={current ? `${fmtWhenLabel(Date.parse(current.generatedAt))}, mark ${fmtPrice(current.mark)}` : "Loading"}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-[13px] text-muted" aria-live="polite">
              {current ? (
                <>
                  <span className="font-medium text-ink">{fmtWhenLabel(Date.parse(current.generatedAt))}</span> · {fmtPrice(current.mark)}
                </>
              ) : maps === null ? (
                "Loading…"
              ) : null}
            </span>
            {current && (
              <div className="ml-auto flex items-center gap-2">
                <Segmented mode="pressed" label="Replay span" value={span} options={SPANS.map((h) => ({ value: h, label: `${h} h` }))} onChange={(v) => setSpan(v as (typeof SPANS)[number])} itemClassName="num" />
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const from = hourFloor(Date.parse(current.generatedAt));
                    void startReplay(from, Math.min(from + span * H, Math.ceil(lastRowT / 60_000) * 60_000));
                  }}
                >
                  <Play size={14} /> Replay
                </Button>
              </div>
            )}
          </div>
          {error === "replay" && <WarnLine>Not enough stored data to replay from this hour.</WarnLine>}
        </div>
      )}

      {replay && frame && (
        <div className="flex flex-col gap-2">
          <Scrubber
            points={replay.frames.map((f): PathPoint => ({ t: f.t, mark: f.mark }))}
            t0={replay.frames[0].t}
            t1={replay.frames[replay.frames.length - 1].t}
            handle={frame.t}
            shade
            label={`Replay at ${fmtWhenLabel(frame.t)}`}
            onProgress={(p) => {
              setPlaying(false);
              setProgress(p);
            }}
            progress={progress}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-[13px] text-muted" aria-live="off">
              <span className="font-medium text-ink">{fmtWhenLabel(frame.t)}</span> · {fmtPrice(frame.mark)}
            </span>
            <div className="ml-auto flex items-center gap-2">
              {reduced ? (
                <Segmented
                  mode="pressed"
                  label="Replay frame"
                  value={progress >= 1 ? "after" : "before"}
                  options={[
                    { value: "before", label: "Before" },
                    { value: "after", label: "After" },
                  ]}
                  onChange={(v) => setProgress(v === "after" ? 1 : 0)}
                />
              ) : (
                <Button
                  size="sm"
                  onClick={() => {
                    if (progress >= 1) setProgress(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? "Pause" : progress >= 1 ? "Again" : "Play"}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={back}>
                Pick hour
              </Button>
            </div>
          </div>
          <ReplayTiles replay={replay} frame={frame} />
        </div>
      )}
    </div>
  );
}

/** Running totals of the replay at the shown frame. */
function ReplayTiles({ replay, frame }: { replay: Replay; frame: ReplayFrame }) {
  const s = replay.summary;
  const r0 = rowAt(replay.rows, s.from), rt = rowAt(replay.rows, frame.t);
  const pct = frame.mark / s.startMark - 1;
  return (
    <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Replay totals" data-testid="replay-totals">
      <Tile className="min-w-0 p-3">
        <div className="text-[13px] text-muted">Move</div>
        <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{signedPct(pct)}</div>
        <div className="num mt-0.5 text-[13px] text-muted">
          {fmtPrice(s.startMark)} → {fmtPrice(frame.mark)}
        </div>
      </Tile>
      <Tile className="min-w-0 p-3">
        <div className="flex items-center gap-1 text-[13px] text-muted">
          <ArrowDown size={13} className="text-long" aria-hidden /> Longs liquidated
          <InfoPopover label="the replay" anchor="map">
            Levels from the map at the start, the price path from 10-minute snapshots.
          </InfoPopover>
        </div>
        <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight" data-testid="replay-longs">
          {c(frame.long.usd)}
        </div>
        <div className="num mt-0.5 text-[13px] text-muted">{frame.long.n.toLocaleString("en-US")} positions</div>
      </Tile>
      <Tile className="min-w-0 p-3">
        <div className="flex items-center gap-1 text-[13px] text-muted">
          <ArrowUp size={13} className="text-short" aria-hidden /> Shorts liquidated
        </div>
        <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight" data-testid="replay-shorts">
          {c(frame.short.usd)}
        </div>
        <div className="num mt-0.5 text-[13px] text-muted">{frame.short.n.toLocaleString("en-US")} positions</div>
      </Tile>
      <Tile className="min-w-0 p-3">
        <div className="text-[13px] text-muted">Long open interest</div>
        {r0 && rt ? (
          <>
            <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{c(rt.long.usd)}</div>
            <div className="num mt-0.5 text-[13px] text-muted">from {c(r0.long.usd)}, closes included</div>
          </>
        ) : (
          <div className="mt-1 text-[13px] text-muted">No snapshot at this time.</div>
        )}
      </Tile>
    </section>
  );
}

/**
 * The day's (or the replay's) price line with a handle; a native range input over it does the dragging and the keys
 * (hours of the day, or replay progress in 1% steps).
 */
function Scrubber(p: {
  points: PathPoint[];
  t0: number;
  t1: number;
  handle: number | null;
  label: string;
  shade?: boolean;
  hours?: number[];
  value?: number | null;
  onHour?: (h: number) => void;
  progress?: number;
  onProgress?: (p: number) => void;
}) {
  const span = Math.max(1, p.t1 - p.t0);
  const marks = p.points.map((q) => q.mark);
  const lo = Math.min(...marks), hi = Math.max(...marks);
  const X = (t: number) => ((t - p.t0) / span) * 1000;
  const Y = (m: number) => (hi > lo ? 36 - ((m - lo) / (hi - lo)) * 32 : 20);
  const d = p.points.map((q, i) => `${i ? "L" : "M"}${X(q.t).toFixed(1)} ${Y(q.mark).toFixed(1)}`).join("");
  const hx = p.handle !== null ? X(p.handle) / 10 : null;
  return (
    <div className="relative h-12 w-full select-none" data-testid="history-scrubber">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden>
        {p.shade && hx !== null && <rect x={0} y={0} width={hx * 10} height={40} fill="var(--text)" opacity={0.05} />}
        {d && <path d={d} fill="none" stroke="var(--muted)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        {p.hours?.map((h) => (
          <rect key={h} x={X(p.t0 + (h + 0.5) * H) - 1} y={38} width={2} height={2} fill="var(--faint)" />
        ))}
      </svg>
      {hx !== null && <span className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-ink" style={{ left: `${hx}%` }} aria-hidden />}
      {p.onHour ? (
        <input
          type="range"
          className="whatif-range"
          min={0}
          max={23}
          step={1}
          value={p.value ?? 23}
          onChange={(e) => p.onHour!(Number(e.target.value))}
          aria-label="Map time (UTC hour)"
          aria-valuetext={p.label}
        />
      ) : (
        <input
          type="range"
          className="whatif-range"
          min={0}
          max={100}
          step={1}
          value={Math.round((p.progress ?? 1) * 100)}
          onChange={(e) => p.onProgress?.(Number(e.target.value) / 100)}
          aria-label="Replay position"
          aria-valuetext={p.label}
        />
      )}
    </div>
  );
}
