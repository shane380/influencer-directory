"use client";

// Searchable campaign filter for the ad tests board. The first group is what
// the board is showing right now; the second is every other campaign the sync
// knows about (switched off, or only running older ads), so a campaign that has
// stopped spending can still be found and opened.

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Loader2, Search } from "lucide-react";

export const ALL_CAMPAIGNS = "All campaigns";

export type OtherCampaign = {
  name: string;
  /** Short reason it is not in the first group, e.g. "not running · 139 ads". */
  hint: string;
};

export function CampaignPicker({
  value,
  shown,
  others,
  busy,
  onPick,
}: {
  value: string;
  /** Campaigns with ads on the board right now. */
  shown: string[];
  /** Every other known campaign. */
  others: OtherCampaign[];
  /** True while a pick is being resolved (looking up when the campaign ran). */
  busy?: boolean;
  onPick: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    inputRef.current?.focus();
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

  const q = query.trim().toLowerCase();
  const shownMatches = useMemo(() => shown.filter((c) => !q || c.toLowerCase().includes(q)), [shown, q]);
  const otherMatches = useMemo(
    () => others.filter((c) => !q || c.name.toLowerCase().includes(q)),
    [others, q],
  );

  function pick(name: string) {
    setOpen(false);
    onPick(name);
  }

  const row = "block w-full text-left px-3 py-1.5 text-[13px] rounded-md transition-colors";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex items-center justify-between gap-2 border border-gray-200 rounded-lg px-2.5 py-1.5 text-[13px] bg-white w-[320px] max-w-full text-gray-900"
      >
        <span className="truncate">{value}</span>
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 text-gray-400 animate-spin flex-shrink-0" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-gray-400 flex-shrink-0" />
        )}
      </button>

      {open && (
        <div className="absolute left-0 z-40 mt-1.5 w-[440px] max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white shadow-xl">
          <div className="relative border-b border-gray-100 p-2">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                const first = shownMatches[0] ?? otherMatches[0]?.name;
                if (first) pick(first);
              }}
              placeholder="Search campaigns, including ones turned off"
              className="w-full h-8 pl-8 pr-2.5 border border-gray-200 rounded-lg text-[13px] focus:outline-none focus:border-gray-400"
            />
          </div>

          <div role="listbox" className="max-h-80 overflow-y-auto p-1.5">
            {!q && (
              <button
                type="button"
                onClick={() => pick(ALL_CAMPAIGNS)}
                className={`${row} ${value === ALL_CAMPAIGNS ? "bg-gray-100 font-semibold text-gray-900" : "text-gray-700 hover:bg-gray-50"}`}
              >
                {ALL_CAMPAIGNS}
              </button>
            )}

            {shownMatches.length > 0 && (
              <>
                <p className="px-3 pt-2.5 pb-1 text-[11px] uppercase tracking-wider font-medium text-gray-400">
                  Showing now
                </p>
                {shownMatches.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => pick(c)}
                    title={c}
                    className={`${row} truncate ${value === c ? "bg-gray-100 font-semibold text-gray-900" : "text-gray-700 hover:bg-gray-50"}`}
                  >
                    {c}
                  </button>
                ))}
              </>
            )}

            {otherMatches.length > 0 && (
              <>
                <p className="px-3 pt-3 pb-1 text-[11px] uppercase tracking-wider font-medium text-gray-400">
                  Turned off or not showing
                </p>
                {otherMatches.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => pick(c.name)}
                    title={c.name}
                    className={`${row} flex items-center justify-between gap-3 ${value === c.name ? "bg-gray-100 font-semibold text-gray-900" : "text-gray-700 hover:bg-gray-50"}`}
                  >
                    <span className="truncate">{c.name}</span>
                    <span className="text-[11px] font-normal text-gray-400 whitespace-nowrap">{c.hint}</span>
                  </button>
                ))}
              </>
            )}

            {shownMatches.length === 0 && otherMatches.length === 0 && (
              <p className="px-3 py-6 text-center text-[13px] text-gray-500">No campaign matches “{query}”.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
