"use client";

// Shared date-range control. Presets resolve to concrete start/end days so the
// same {start,end} drives every API that takes a window (affiliate revenue,
// whitelisting spend, ad performance). One button shows the active range; it
// opens a panel with one-click presets on the left and a two-month calendar for
// picking any custom range on the right.

import { useEffect, useRef, useState } from "react";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

export type RangePreset =
  | "today"
  | "yesterday"
  | "7d"
  | "14d"
  | "30d"
  | "90d"
  | "mtd"
  | "last_month"
  | "ytd"
  | "custom";
export type ResolvedRange = { start: string; end: string; preset: RangePreset };

type FixedPreset = Exclude<RangePreset, "custom">;

// Grouped the way the panel lists them; a divider is drawn between groups.
const PRESET_GROUPS: { value: FixedPreset; label: string }[][] = [
  [
    { value: "today", label: "Today" },
    { value: "yesterday", label: "Yesterday" },
  ],
  [
    { value: "7d", label: "Last 7 days" },
    { value: "14d", label: "Last 14 days" },
    { value: "30d", label: "Last 30 days" },
    { value: "90d", label: "Last 90 days" },
  ],
  [
    { value: "mtd", label: "This month" },
    { value: "last_month", label: "Last month" },
    { value: "ytd", label: "Year to date" },
  ],
];
const PRESET_LABELS = Object.fromEntries(
  PRESET_GROUPS.flat().map((p) => [p.value, p.label]),
) as Record<FixedPreset, string>;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Today's calendar date as the viewer sees it, carried as a UTC-midnight Date so
// all the day arithmetic below stays timezone-free. (Reading the UTC date
// instead would make "today" tomorrow every evening in the Americas.)
function todayUTC(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

function dayOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseDay(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}

// Map a preset to a concrete inclusive [start, end] window of calendar days.
export function resolveRange(preset: FixedPreset): ResolvedRange {
  const today = todayUTC();
  const start = new Date(today);
  const end = new Date(today);
  if (preset === "yesterday") {
    start.setUTCDate(today.getUTCDate() - 1);
    end.setUTCDate(today.getUTCDate() - 1);
  } else if (preset === "7d") start.setUTCDate(today.getUTCDate() - 6);
  else if (preset === "14d") start.setUTCDate(today.getUTCDate() - 13);
  else if (preset === "30d") start.setUTCDate(today.getUTCDate() - 29);
  else if (preset === "90d") start.setUTCDate(today.getUTCDate() - 89);
  else if (preset === "mtd") start.setUTCDate(1);
  else if (preset === "last_month") {
    start.setUTCMonth(today.getUTCMonth() - 1, 1);
    end.setUTCDate(0); // day 0 of this month = last day of the previous one
  } else if (preset === "ytd") start.setUTCMonth(0, 1); // Jan 1 of current year
  return { start: dayOnly(start), end: dayOnly(end), preset };
}

const fmtShort = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fmtLong = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const fmtMonth = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// "Nov 1 – Nov 19, 2026"; the first year is spelled out only when it differs.
export function formatSpan(start: string, end: string): string {
  if (!DAY_RE.test(start) || !DAY_RE.test(end)) return `${start} – ${end}`;
  if (start === end) return fmtLong.format(parseDay(end));
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${(sameYear ? fmtShort : fmtLong).format(parseDay(start))} – ${fmtLong.format(parseDay(end))}`;
}

function rangeLabel(r: ResolvedRange): string {
  return r.preset !== "custom" && PRESET_LABELS[r.preset]
    ? PRESET_LABELS[r.preset]
    : formatSpan(r.start, r.end);
}

type MonthRef = { y: number; m: number }; // m is 0-based

function shiftMonth({ y, m }: MonthRef, by: number): MonthRef {
  const d = new Date(Date.UTC(y, m + by, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}

// The calendar shows two months; open with the range's end month on the right.
function leftMonthFor(end: string): MonthRef {
  const d = DAY_RE.test(end) ? parseDay(end) : todayUTC();
  return shiftMonth({ y: d.getUTCFullYear(), m: d.getUTCMonth() }, -1);
}

function MonthGrid({
  month,
  lo,
  hi,
  today,
  onPick,
  onHover,
}: {
  month: MonthRef;
  lo: string | null;
  hi: string | null;
  today: string;
  onPick: (day: string) => void;
  onHover: (day: string | null) => void;
}) {
  const first = new Date(Date.UTC(month.y, month.m, 1));
  const daysInMonth = new Date(Date.UTC(month.y, month.m + 1, 0)).getUTCDate();
  const cells: (string | null)[] = Array(first.getUTCDay()).fill(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(dayOnly(new Date(Date.UTC(month.y, month.m, d))));

  return (
    <div className="w-[252px]">
      <div className="h-8 flex items-center justify-center text-sm font-semibold text-gray-900">
        {fmtMonth.format(first)}
      </div>
      <div className="grid grid-cols-7 mt-1">
        {WEEKDAYS.map((w) => (
          <div key={w} className="h-7 flex items-center justify-center text-[11px] text-gray-400">
            {w}
          </div>
        ))}
        {cells.map((day, i) => {
          if (!day) return <div key={`blank-${i}`} />;
          const future = day > today;
          const isEdge = day === lo || day === hi;
          const inRange = !!lo && !!hi && day > lo && day < hi;
          return (
            <button
              key={day}
              type="button"
              disabled={future}
              onClick={() => onPick(day)}
              onMouseEnter={() => onHover(day)}
              aria-label={fmtLong.format(parseDay(day))}
              aria-pressed={isEdge}
              className={`h-9 text-sm transition-colors ${
                isEdge
                  ? "bg-gray-900 text-white font-medium rounded-md"
                  : inRange
                    ? "bg-gray-100 text-gray-900"
                    : future
                      ? "text-gray-300 cursor-not-allowed"
                      : "text-gray-700 hover:bg-gray-100 rounded-md"
              } ${day === today && !isEdge ? "font-semibold underline underline-offset-4" : ""}`}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DateRangePicker({
  value,
  onChange,
}: {
  value: ResolvedRange;
  onChange: (next: ResolvedRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  // Draft selection inside the open panel; nothing reaches the page until a
  // preset is clicked or Apply is pressed.
  const [draftStart, setDraftStart] = useState<string | null>(null);
  const [draftEnd, setDraftEnd] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [leftMonth, setLeftMonth] = useState<MonthRef>(() => leftMonthFor(value.end));
  const rootRef = useRef<HTMLDivElement>(null);

  const today = dayOnly(todayUTC());

  function openPanel() {
    setDraftStart(value.start);
    setDraftEnd(value.end);
    setHover(null);
    setLeftMonth(leftMonthFor(value.end));
    // Open toward whichever side has room, so the panel never runs off-screen.
    const rect = rootRef.current?.getBoundingClientRect();
    setAlignRight(!!rect && rect.left + 760 > window.innerWidth);
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // First click starts a range, second click finishes it (in either order);
  // a third click starts over.
  function pick(day: string) {
    if (!draftStart || draftEnd) {
      setDraftStart(day);
      setDraftEnd(null);
    } else if (day < draftStart) {
      setDraftEnd(draftStart);
      setDraftStart(day);
    } else {
      setDraftEnd(day);
    }
  }

  // What the calendar paints: the finished range, or the start plus wherever
  // the pointer is while the second day is still being chosen.
  const tail = draftEnd ?? (draftStart && hover ? hover : draftStart);
  const lo = draftStart && tail ? (tail < draftStart ? tail : draftStart) : draftStart;
  const hi = draftStart && tail ? (tail < draftStart ? draftStart : tail) : draftStart;

  const canApply = !!draftStart;
  function apply() {
    if (!draftStart) return;
    onChange({ start: draftStart, end: draftEnd ?? draftStart, preset: "custom" });
    setOpen(false);
  }

  // Typed dates: accept only complete, non-future days and keep start <= end.
  function typeStart(v: string) {
    if (!DAY_RE.test(v) || v > today) return;
    setDraftStart(v);
    setDraftEnd(draftEnd && draftEnd >= v ? draftEnd : v);
    setLeftMonth(leftMonthFor(draftEnd && draftEnd >= v ? draftEnd : v));
  }
  function typeEnd(v: string) {
    if (!DAY_RE.test(v) || v > today) return;
    setDraftEnd(v);
    if (!draftStart || draftStart > v) setDraftStart(v);
    setLeftMonth(leftMonthFor(v));
  }

  const rightMonth = shiftMonth(leftMonth, 1);
  const todayMonth = today.slice(0, 7);
  const rightKey = `${rightMonth.y}-${String(rightMonth.m + 1).padStart(2, "0")}`;
  const atLatest = rightKey >= todayMonth;

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openPanel())}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={formatSpan(value.start, value.end)}
        className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium text-gray-900 transition-colors ${
          open ? "border-gray-300 bg-gray-100" : "border-gray-200 bg-white hover:bg-gray-50"
        }`}
      >
        <Calendar className="h-4 w-4 text-gray-500" />
        <span className="whitespace-nowrap">{rangeLabel(value)}</span>
        <ChevronDown className={`h-4 w-4 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Choose date range"
          className={`absolute z-50 mt-2 flex max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white shadow-xl ${
            alignRight ? "right-0" : "left-0"
          }`}
        >
          <div className="w-40 shrink-0 border-r border-gray-100 p-2">
            {PRESET_GROUPS.map((group, gi) => (
              <div key={gi} className={gi > 0 ? "mt-1.5 border-t border-gray-100 pt-1.5" : ""}>
                {group.map((p) => {
                  const active = value.preset === p.value;
                  return (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => {
                        onChange(resolveRange(p.value));
                        setOpen(false);
                      }}
                      className={`block w-full rounded-md px-2.5 py-1.5 text-left text-sm transition-colors ${
                        active
                          ? "bg-gray-100 font-semibold text-gray-900"
                          : "text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            ))}
            <div className="mt-1.5 border-t border-gray-100 pt-1.5">
              <div
                className={`rounded-md px-2.5 py-1.5 text-sm ${
                  value.preset === "custom" ? "bg-gray-100 font-semibold text-gray-900" : "text-gray-400"
                }`}
              >
                Custom range
              </div>
            </div>
          </div>

          <div className="min-w-0 p-4">
            <div className="flex items-center gap-2">
              <input
                type="date"
                aria-label="Start date"
                value={draftStart ?? ""}
                max={today}
                onChange={(e) => typeStart(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && apply()}
                className="h-9 w-full min-w-0 flex-1 rounded-lg border border-gray-200 px-2.5 text-sm text-gray-900 focus:border-gray-400 focus:outline-none"
              />
              <span className="text-gray-400">→</span>
              <input
                type="date"
                aria-label="End date"
                value={draftEnd ?? ""}
                max={today}
                onChange={(e) => typeEnd(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && apply()}
                className="h-9 w-full min-w-0 flex-1 rounded-lg border border-gray-200 px-2.5 text-sm text-gray-900 focus:border-gray-400 focus:outline-none"
              />
            </div>

            <div className="relative mt-3" onMouseLeave={() => setHover(null)}>
              <button
                type="button"
                aria-label="Previous month"
                onClick={() => setLeftMonth((m) => shiftMonth(m, -1))}
                className="absolute left-0 top-0 flex h-8 w-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next month"
                disabled={atLatest}
                onClick={() => setLeftMonth((m) => shiftMonth(m, 1))}
                className="absolute right-0 top-0 flex h-8 w-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 disabled:cursor-not-allowed disabled:text-gray-200 disabled:hover:bg-transparent"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <div className="flex gap-6">
                {/* The older month is dropped on narrow screens; the arrows still page through. */}
                <div className="hidden md:block">
                  <MonthGrid month={leftMonth} lo={lo} hi={hi} today={today} onPick={pick} onHover={setHover} />
                </div>
                <MonthGrid month={rightMonth} lo={lo} hi={hi} today={today} onPick={pick} onHover={setHover} />
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
              <span className="text-xs text-gray-500">
                {draftStart && !draftEnd
                  ? "Pick an end date"
                  : draftStart && draftEnd
                    ? formatSpan(draftStart, draftEnd)
                    : ""}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canApply}
                  onClick={apply}
                  className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:bg-gray-200"
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
