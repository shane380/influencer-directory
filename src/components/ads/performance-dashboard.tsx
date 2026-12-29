"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search, ChevronDown, ChevronRight, ChevronLeft, Play, Images, TrendingUp, X, ExternalLink, CheckCircle2 } from "lucide-react";
import { DateRangePicker, type ResolvedRange, formatSpan, resolveRange } from "@/components/partnerships/date-range-picker";
import { CampaignPicker, type OtherCampaign } from "./campaign-picker";
import { ScaleToCboDialog, type ScaleTarget } from "./scale-to-cbo-dialog";
import {
  type PerfAd,
  type MetricKey,
  METRIC_LABEL,
  aggregate,
  aggregatePrev,
  aggregateComparable,
  formatMetric,
  groupByCreator,
  launchStatus,
  newTests,
  type LaunchWindow,
  rankBy,
  MIN_IMPRESSIONS_FOR_RATE,
  MIN_SPEND_FOR_RETURN,
  money,
  trend,
} from "@/lib/ads-performance";

type Tab = "all" | "wl";
type SortKey = "spend" | "ctr" | "roas";
type Scope = "All" | "Partnership" | "Non-partnership";

const TABLE_COLUMNS: MetricKey[] = ["spend", "revenue", "roas", "purchases", "ctr", "cpa"];
type TestView = "cards" | "list";
type TestSort = MetricKey | "name" | "days";
const TEST_VIEW_KEY = "ads-perf:test-view";
const CARD_METRICS: MetricKey[] = ["spend", "revenue", "roas", "purchases", "ctr", "cpa"];
const ROWS_PER_PAGE = 25;

/** Uppercase micro-label used throughout, matching the app's existing tables. */
function Label({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] uppercase tracking-wider text-gray-500 font-medium">{children}</div>
  );
}

function Delta({
  metric,
  current,
  prev,
  show = true,
}: {
  metric: MetricKey;
  current: number | null;
  prev: number | null | undefined;
  /** False when stored history does not cover the comparison window. */
  show?: boolean;
}) {
  if (!show) return null;
  const t = trend(metric, current, prev);
  return <span className={`text-[11px] font-semibold ${t.className}`}>{t.label}</span>;
}

/**
 * Meta's effective_status, as a reader would say it. Anything paused above the
 * ad (ad set / campaign) still reads "Paused" — the ad isn't delivering.
 */
function deliveryStatus(status: string | null): { label: string; className: string } {
  switch (status) {
    case "ACTIVE":
      return { label: "Live", className: "bg-emerald-50 text-emerald-700" };
    case "PAUSED":
    case "ADSET_PAUSED":
    case "CAMPAIGN_PAUSED":
      return { label: "Paused", className: "bg-gray-100 text-gray-600" };
    case "IN_PROCESS":
    case "PENDING_REVIEW":
      return { label: "In review", className: "bg-sky-50 text-sky-700" };
    case "WITH_ISSUES":
    case "DISAPPROVED":
      return { label: "Issue", className: "bg-red-50 text-red-700" };
    case null:
      return { label: "Unknown", className: "bg-gray-100 text-gray-500" };
    default:
      return {
        label: status.toLowerCase().replace(/_/g, " "),
        className: "bg-gray-100 text-gray-600",
      };
  }
}

/** "Running 12d · since 7 Nov" — how long the ad has had to prove itself. */
function runningFor(ad: PerfAd): string {
  if (ad.days_live == null) return "No launch date";
  const since = ad.created_time
    ? new Date(ad.created_time).toLocaleDateString(undefined, { day: "numeric", month: "short" })
    : null;
  const span =
    ad.days_live === 0 ? "Launched today" : ad.days_live === 1 ? "Running 1 day" : `Running ${ad.days_live} days`;
  return since ? `${span} · since ${since}` : span;
}

function ScaleButton({
  onClick,
  compact = false,
  again = false,
}: {
  onClick: () => void;
  compact?: boolean;
  /** Already scaled once — label it so a repeat is deliberate. */
  again?: boolean;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title="Re-run this ad in a CBO ad set on the same post, keeping its engagement"
      className={`inline-flex items-center gap-1 rounded-md border whitespace-nowrap ${
        again
          ? "border-gray-200 text-gray-400 hover:border-gray-400 hover:text-gray-700"
          : "border-gray-200 text-gray-700 hover:border-gray-900 hover:text-gray-900"
      } ${compact ? "px-1.5 py-0.5 text-[10.5px]" : "px-2 py-1 text-[11.5px]"}`}
    >
      <TrendingUp className={compact ? "h-3 w-3" : "h-3.5 w-3.5"} />
      {again ? "Scale again" : "Scale to CBO"}
    </button>
  );
}

/** "Scaled" mark: this ad has already been re-run in another ad set from here. */
function ScaledBadge({ scaled }: { scaled: PerfAd["scaled"] }) {
  if (!scaled) return null;
  const when = new Date(scaled.last_at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <span
      title={`Scaled${scaled.adset ? ` to ${scaled.adset}` : ""} on ${when}${scaled.count > 1 ? ` (${scaled.count} times)` : ""}`}
      className="inline-flex items-center gap-1 text-[10px] font-semibold rounded-full px-2 py-0.5 bg-indigo-50 text-indigo-700 whitespace-nowrap"
    >
      <CheckCircle2 className="h-3 w-3" /> Scaled{scaled.count > 1 ? ` ×${scaled.count}` : ""}
    </span>
  );
}

function SelectBox({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      title="Select to scale with others"
      className="h-3.5 w-3.5 rounded border-gray-300 accent-gray-900 cursor-pointer"
    />
  );
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex bg-gray-100 rounded-lg p-1 gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 rounded-md text-[13px] transition-colors ${
            value === o.value
              ? "bg-white text-gray-900 font-medium shadow-sm"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Creative thumbnail with a play/carousel affordance; click opens the preview. */
function Thumb({ ad, className, onOpen }: { ad: PerfAd; className: string; onOpen?: () => void }) {
  return (
    <div
      onClick={onOpen ? (e) => { e.stopPropagation(); onOpen(); } : undefined}
      title={onOpen ? "Preview" : undefined}
      className={`relative bg-gray-100 overflow-hidden flex-shrink-0 ${onOpen ? "cursor-zoom-in" : ""} ${className}`}
    >
      {ad.thumbnail_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={ad.thumbnail_url} alt="" className="w-full h-full object-cover" loading="lazy" />
      ) : (
        <div className="w-full h-full bg-gray-100" />
      )}
      {(ad.has_video || ad.has_carousel) && (
        <div className="absolute bottom-1 right-1 bg-black/55 rounded p-0.5">
          {ad.has_video ? (
            <Play className="h-2.5 w-2.5 text-white fill-white" />
          ) : (
            <Images className="h-2.5 w-2.5 text-white" />
          )}
        </div>
      )}
    </div>
  );
}

/** Landing-page lookup shown under the preview; read live from the creative. */
function LandingPageLine({ adId }: { adId: string }) {
  const [state, setState] = useState<
    { phase: "loading" } | { phase: "error"; message: string } | { phase: "ok"; url: string | null; urlTags: string | null }
  >({ phase: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ phase: "loading" });
    fetch(`/api/ads/landing?adId=${encodeURIComponent(adId)}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Couldn't read the landing page");
        return data as { url: string | null; urlTags: string | null };
      })
      .then((d) => { if (!cancelled) setState({ phase: "ok", url: d.url, urlTags: d.urlTags }); })
      .catch((e) => { if (!cancelled) setState({ phase: "error", message: e.message }); });
    return () => { cancelled = true; };
  }, [adId]);

  if (state.phase === "loading") {
    return (
      <p className="text-[11px] text-white/60 inline-flex items-center gap-1">
        <Loader2 className="h-3 w-3 animate-spin" /> Reading landing page…
      </p>
    );
  }
  if (state.phase === "error") return <p className="text-[11px] text-amber-300">{state.message}</p>;
  if (!state.url) return <p className="text-[11px] text-white/60">No landing page on this ad (post engagement or no link).</p>;

  // Show the page without the tracking noise; the full URL is still the href.
  let readable = state.url;
  try {
    const u = new URL(state.url);
    readable = `${u.host}${u.pathname}`.replace(/\/$/, "");
  } catch {
    // Leave as-is.
  }
  return (
    <p className="text-[12px] text-white min-w-0 flex items-center gap-1.5">
      <span className="text-white/60 text-[11px] uppercase tracking-wide">Lands on</span>
      <a
        href={state.url}
        target="_blank"
        rel="noreferrer"
        className="truncate underline underline-offset-2 decoration-white/40 hover:decoration-white inline-flex items-center gap-1 max-w-[520px]"
        title={state.url + (state.urlTags ? `?${state.urlTags}` : "")}
      >
        {readable} <ExternalLink className="h-3 w-3 flex-shrink-0" />
      </a>
    </p>
  );
}

type PlacementMedia = { kind: "video" | "image"; url: string | null; poster: string | null };
type PlacementView = "feed" | "story";

/**
 * Bigger look at one creative, in feed or story/reels dimensions. Feed uses
 * what the sync already mirrored (Mux video, carousel frames, still). Story
 * fetches the ad's 9:16 asset: launcher ads keep it on R2 and it plays; other
 * ads only yield Meta's poster frame. With no 9:16 asset at all, the feed
 * creative is shown cropped the way stories would crop it. Escape or the
 * backdrop closes it.
 */
function MediaPreview({
  ad,
  onClose,
  onScale,
}: {
  ad: PerfAd;
  onClose: () => void;
  onScale?: () => void;
}) {
  const frames = ad.carousel_urls || [];
  const [frame, setFrame] = useState(0);
  const [view, setView] = useState<PlacementView>("feed");
  const [media, setMedia] = useState<
    | { phase: "idle" }
    | { phase: "loading" }
    | { phase: "error"; message: string }
    | { phase: "ok"; feed: PlacementMedia | null; vertical: PlacementMedia | null; source: "launcher" | "meta" }
  >({ phase: "idle" });

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (view === "feed" && frames.length > 1 && e.key === "ArrowRight") setFrame((f) => Math.min(frames.length - 1, f + 1));
      if (view === "feed" && frames.length > 1 && e.key === "ArrowLeft") setFrame((f) => Math.max(0, f - 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, frames.length, view]);

  // Only fetch the per-placement assets once stories are asked for, and only
  // once per ad. The request must not depend on `media` itself: an effect
  // keyed on the loading state re-runs when it flips to "loading" and cancels
  // the fetch it just started (the "stuck on Loading 9:16" bug).
  const requestedFor = useRef<string | null>(null);
  useEffect(() => {
    if (view !== "story" || requestedFor.current === ad.ad_id) return;
    requestedFor.current = ad.ad_id;
    let cancelled = false;
    setMedia({ phase: "loading" });
    fetch(`/api/ads/media?adId=${encodeURIComponent(ad.ad_id)}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Couldn't read the ad's media");
        return data;
      })
      .then((d) => { if (!cancelled) setMedia({ phase: "ok", feed: d.feed, vertical: d.vertical, source: d.source }); })
      .catch((e) => { if (!cancelled) setMedia({ phase: "error", message: e.message }); });
    return () => {
      // Unmount or a different ad: drop the result and allow a fresh request.
      cancelled = true;
      if (requestedFor.current === ad.ad_id) requestedFor.current = null;
    };
  }, [view, ad.ad_id]);

  const d = deliveryStatus(ad.status);
  const mediaCls = "max-h-[70vh] max-w-[92vw] w-auto h-auto";

  function feedMedia() {
    if (ad.mux_playback_id) {
      return (
        <video
          src={`https://stream.mux.com/${ad.mux_playback_id}/capped-1080p.mp4`}
          poster={`https://image.mux.com/${ad.mux_playback_id}/thumbnail.jpg?time=0`}
          controls
          autoPlay
          playsInline
          className={mediaCls}
        />
      );
    }
    if (frames.length > 0) {
      return (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={frames[frame]} alt="" className={`${mediaCls} object-contain`} />
          {frame > 0 && (
            <button
              onClick={() => setFrame((f) => f - 1)}
              className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/50 hover:bg-black/70 text-white rounded-full p-1.5"
              aria-label="Previous frame"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          {frame < frames.length - 1 && (
            <button
              onClick={() => setFrame((f) => f + 1)}
              className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/50 hover:bg-black/70 text-white rounded-full p-1.5"
              aria-label="Next frame"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
          {frames.length > 1 && (
            <div className="absolute bottom-2 inset-x-0 flex justify-center gap-1">
              {frames.map((_, i) => (
                <span key={i} className={`h-1.5 w-1.5 rounded-full ${i === frame ? "bg-white" : "bg-white/40"}`} />
              ))}
            </div>
          )}
        </>
      );
    }
    if (ad.thumbnail_url) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={ad.thumbnail_url} alt="" className={`${mediaCls} object-contain`} />;
    }
    return (
      <div className="w-[320px] h-[400px] flex items-center justify-center text-white/60 text-sm">
        No creative stored for this ad
      </div>
    );
  }

  /** 9:16 phone-shaped frame; children fill it. */
  function StoryFrame({ children, note }: { children: React.ReactNode; note?: string | null }) {
    return (
      <div className="flex flex-col items-center gap-2">
        <div className="relative bg-black rounded-2xl overflow-hidden h-[70vh] aspect-[9/16] flex items-center justify-center">
          {children}
        </div>
        {note && <p className="text-[11px] text-white/60 max-w-[320px] text-center">{note}</p>}
      </div>
    );
  }

  function storyMedia() {
    if (media.phase === "loading" || media.phase === "idle") {
      return (
        <StoryFrame>
          <span className="text-white/60 text-[13px] inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading 9:16 asset…
          </span>
        </StoryFrame>
      );
    }
    if (media.phase === "error") {
      return <StoryFrame note={media.message}>{feedCover()}</StoryFrame>;
    }
    const v = media.vertical;
    if (v?.kind === "video" && v.url) {
      return (
        <StoryFrame>
          <video src={v.url} poster={v.poster || undefined} controls autoPlay playsInline className="w-full h-full object-cover" />
        </StoryFrame>
      );
    }
    if (v?.kind === "video" && v.poster) {
      return (
        <StoryFrame note="Meta doesn't serve this ad's video file, so this is the 9:16 version's poster frame.">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={v.poster} alt="" className="w-full h-full object-cover" />
        </StoryFrame>
      );
    }
    if (v?.kind === "image" && v.url) {
      return (
        <StoryFrame>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={v.url} alt="" className="w-full h-full object-cover" />
        </StoryFrame>
      );
    }
    return (
      <StoryFrame note="No separate 9:16 asset on this ad — this is the feed creative as stories and reels would crop it.">
        {feedCover()}
      </StoryFrame>
    );
  }

  /** The feed creative filling a 9:16 frame — what Meta does when there is no vertical asset. */
  function feedCover() {
    if (ad.mux_playback_id) {
      return (
        <video
          src={`https://stream.mux.com/${ad.mux_playback_id}/capped-1080p.mp4`}
          poster={`https://image.mux.com/${ad.mux_playback_id}/thumbnail.jpg?time=0`}
          controls
          autoPlay
          playsInline
          className="w-full h-full object-cover"
        />
      );
    }
    const src = frames[0] || ad.thumbnail_url;
    // eslint-disable-next-line @next/next/no-img-element
    return src ? <img src={src} alt="" className="w-full h-full object-cover" /> : null;
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={onClose}>
      <button
        onClick={onClose}
        className="absolute top-4 right-4 text-white/70 hover:text-white"
        aria-label="Close preview"
      >
        <X className="h-6 w-6" />
      </button>
      <div className="flex flex-col items-center gap-3 max-w-[92vw]" onClick={(e) => e.stopPropagation()}>
        <div className="bg-white/10 rounded-lg p-0.5 flex">
          {([["feed", "Feed"], ["story", "Story & Reels"]] as [PlacementView, string][]).map(([v, label]) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`px-3 py-1 rounded-md text-[12px] transition-colors ${
                view === v ? "bg-white text-gray-900 font-medium" : "text-white/80 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {view === "feed" ? (
          <div className="relative bg-black rounded-lg overflow-hidden flex items-center justify-center">
            {feedMedia()}
          </div>
        ) : (
          storyMedia()
        )}

        <div className="flex flex-col items-center gap-1.5 text-white max-w-full">
          <div className="flex items-center gap-3 max-w-full">
            <div className="min-w-0">
              <p className="text-[13px] font-medium truncate">{ad.name || "Untitled ad"}</p>
              <p className="text-[11px] text-white/60 truncate">
                {ad.campaign || "—"}
                {ad.adset ? ` › ${ad.adset}` : ""}
                {ad.handle ? ` · @${ad.handle}` : ""}
              </p>
            </div>
            <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 whitespace-nowrap ${d.className}`}>
              {d.label}
            </span>
            <span className="text-[11px] text-white/60 whitespace-nowrap">{runningFor(ad)}</span>
            {onScale && (
              <button
                onClick={onScale}
                className="inline-flex items-center gap-1.5 bg-white text-gray-900 rounded-full px-3 py-1 text-[12px] font-medium hover:bg-gray-100 whitespace-nowrap"
              >
                <TrendingUp className="h-3.5 w-3.5" /> {ad.scaled ? "Scale again" : "Scale to CBO"}
              </button>
            )}
          </div>
          <LandingPageLine adId={ad.ad_id} />
        </div>
      </div>
    </div>
  );
}

export function PerformanceDashboard({ canScale = false }: { canScale?: boolean }) {
  const [range, setRange] = useState<ResolvedRange>(() => resolveRange("30d"));
  const [data, setData] = useState<{
    ads: PerfAd[];
    campaigns: string[];
    creators: string[];
    range: { start: string; end: string };
    previous: { start: string; end: string };
    data_since: string | null;
    comparison_complete: boolean;
    purchases_complete: boolean;
    purchases_unknown_share: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("all");
  const [sort, setSort] = useState<SortKey>("spend");
  // 30 rather than 7: on this account no partnership ad launched in the last
  // week, so a 7-day default opens straight onto an empty section — which is
  // what made this feature look broken in the first place. 30 always has
  // content and narrows in one click.
  const [launchWindow, setLaunchWindow] = useState<LaunchWindow>(30);
  const [scope, setScope] = useState<Scope>("All");
  const [query, setQuery] = useState("");
  const [campaign, setCampaign] = useState("All campaigns");
  const [creator, setCreator] = useState("All creators");
  const [tableSort, setTableSort] = useState<MetricKey | "name">("spend");
  const [page, setPage] = useState(0);
  const [openCreator, setOpenCreator] = useState<string | null>(null);
  // New ad tests board: narrow to one campaign / ad set to read one test at a time.
  const [testCampaign, setTestCampaign] = useState("All campaigns");
  const [testAdset, setTestAdset] = useState("All ad sets");
  // Every campaign the sync knows, so ones that have stopped spending can still
  // be picked. Loaded once; a failure just leaves the picker with the live list.
  const [allCampaigns, setAllCampaigns] = useState<{ name: string; ads: number; partnership_ads: number }[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/ads/campaigns")
      .then((r) => (r.ok ? r.json() : { campaigns: [] }))
      .then((d) => { if (!cancelled) setAllCampaigns(d.campaigns || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // Set when picking a switched-off campaign moved the date range, so the move
  // is explained on screen and can be undone in one click.
  const [jump, setJump] = useState<{ campaign: string; back: ResolvedRange; backWindow: LaunchWindow } | null>(null);
  const [jumpBusy, setJumpBusy] = useState(false);
  const [jumpError, setJumpError] = useState<string | null>(null);
  // Changing the dates reloads the page body, which drops the scroll position.
  // When the change came from inside the tests board, bring the board back.
  const testsRef = useRef<HTMLElement>(null);
  const returnToTests = useRef(false);
  useEffect(() => {
    if (loading || !returnToTests.current) return;
    returnToTests.current = false;
    testsRef.current?.scrollIntoView({ block: "start" });
  }, [loading]);
  // A date change made by hand supersedes any jump.
  const changeRange = (r: ResolvedRange) => { setRange(r); setPage(0); setJump(null); setJumpError(null); };
  // Free-text match on the ad set name: tests of one idea are spread across
  // many ad sets that share a phrase in the title ("between hours", "study").
  const [testAdsetQuery, setTestAdsetQuery] = useState("");
  // Cards read one ad at a time; the list lines the numbers up for comparing.
  // Remembered per browser — a one-time preference, not shared state.
  const [testView, setTestView] = useState<TestView>(() => {
    try {
      return localStorage.getItem(TEST_VIEW_KEY) === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });
  const [testSort, setTestSort] = useState<TestSort>("spend");
  const [scaleAds, setScaleAds] = useState<ScaleTarget[] | null>(null);
  const [previewAd, setPreviewAd] = useState<PerfAd | null>(null);
  // Scale actions taken in this visit, so the badge appears before a reload.
  const [scaledNow, setScaledNow] = useState<Map<string, string | null>>(new Map());
  // Multi-select for batch scaling; keyed by ad id so it survives re-sorts.
  const [selected, setSelected] = useState<Map<string, ScaleTarget>>(new Map());
  const isSelected = (id: string) => selected.has(id);
  const toggleSelected = (ad: PerfAd) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(ad.ad_id)) next.delete(ad.ad_id);
      else next.set(ad.ad_id, { adId: ad.ad_id, adName: ad.name });
      return next;
    });
  const scaleOne = (ad: PerfAd) => setScaleAds([{ adId: ad.ad_id, adName: ad.name }]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/ads/performance?start=${range.start}&end=${range.end}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);
        return r.json();
      })
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [range.start, range.end]);

  // Switching tabs resets every downstream control — leaving a creator filter
  // applied while moving to "All ads" silently hides most of the account.
  function switchTab(next: Tab) {
    setTab(next);
    setPage(0);
    setOpenCreator(null);
    setCreator("All creators");
    setCampaign("All campaigns");
    setQuery("");
    setScope("All");
    setTestCampaign("All campaigns");
    setTestAdset("All ad sets");
    setTestAdsetQuery("");
    setSelected(new Map());
  }

  const allAds = useMemo(() => {
    const ads = data?.ads || [];
    if (scaledNow.size === 0) return ads;
    const now = new Date().toISOString();
    return ads.map((a) => {
      const adset = scaledNow.get(a.ad_id);
      if (adset === undefined) return a;
      return {
        ...a,
        scaled: a.scaled
          ? { count: a.scaled.count + 1, last_at: now, adset: adset ?? a.scaled.adset }
          : { count: 1, last_at: now, adset },
      };
    });
  }, [data, scaledNow]);

  // When the comparison window starts before the fact table does, the previous
  // period is only partially covered and every delta would overstate growth by
  // the size of the gap. Showing nothing is the honest option — a wrong number
  // here is worse than no number, because it reads as a real trend.
  const showDeltas = data?.comparison_complete !== false;

  // Purchase counts only exist from the point the account-wide sync started.
  // Ranges reaching into backfilled history render Purchases, CPA and AOV as
  // "—" rather than a number that is understated by an unknowable amount.
  const purchasesKnown = data?.purchases_complete !== false;
  // Non-zero but under the suppression threshold: the figures stand, with a note.
  const purchasesApprox = purchasesKnown && (data?.purchases_unknown_share ?? 0) > 0;

  // Ads that actually delivered in the selected range. An ad present only
  // because it ran in the COMPARISON window would otherwise show up as a $0 row.
  const scoped = useMemo(
    () => allAds.filter((a) => a.in_range && (tab === "all" || a.partnership)),
    [allAds, tab],
  );

  const summary = useMemo(() => {
    const cur = aggregate(scoped);
    const { metrics: prev, comparable } = aggregatePrev(scoped);
    // Compare like with like: the current figure used for the delta covers only
    // the ads that also existed last period.
    const curComparable = aggregateComparable(scoped);
    return { cur, prev, curComparable, comparable, newCount: scoped.length - comparable };
  }, [scoped]);

  const topAds = useMemo(() => rankBy(scoped, sort, 4), [scoped, sort]);

  const compare = useMemo(() => {
    const inRange = allAds.filter((a) => a.in_range);
    const totalSpend = inRange.reduce((s, a) => s + a.spend, 0);
    return [
      { title: "Whitelisting", list: inRange.filter((a) => a.partnership), accent: "bg-indigo-600" },
      { title: "Brand ads", list: inRange.filter((a) => !a.partnership), accent: "bg-gray-900" },
    ].map((c) => {
      const cur = aggregate(c.list);
      const { metrics: prev } = aggregatePrev(c.list);
      return {
        ...c,
        cur,
        prev,
        count: c.list.length,
        // Share is measured against TOTAL account spend, not against each other,
        // so the two bars are comparable to the account as a whole.
        share: totalSpend > 0 ? (cur.spend / totalSpend) * 100 : 0,
      };
    });
  }, [allAds]);

  const creatorRows = useMemo(() => groupByCreator(scoped), [scoped]);

  // Every ad known for the active scope, including ones with no delivery in the
  // selected range. "First ad ever" has to be judged against a creator's real
  // history, not just what this window happens to contain — otherwise a creator
  // who paused for a month reads as brand new.
  const scopeAll = useMemo(
    () => allAds.filter((a) => tab === "all" || a.partnership),
    [allAds, tab],
  );

  const tests = useMemo(
    () => newTests(scoped, scopeAll, launchWindow),
    [scoped, scopeAll, launchWindow],
  );

  const testCampaigns = useMemo(
    () => Array.from(new Set(tests.ads.map((a) => a.campaign).filter(Boolean) as string[])).sort(),
    [tests],
  );
  // A campaign picked under one date range or age cut may not exist under the
  // next; fall back to "all" rather than leave the board silently empty.
  // Only judged once the loaded data is for the range on screen: a jump to a
  // switched-off campaign sets the campaign and the range together, and the
  // campaign is not in the old data.
  const dataIsCurrent = !!data && data.range.start === range.start && data.range.end === range.end;
  useEffect(() => {
    if (dataIsCurrent && testCampaign !== "All campaigns" && !testCampaigns.includes(testCampaign)) {
      setTestCampaign("All campaigns");
      setTestAdset("All ad sets");
    }
  }, [dataIsCurrent, testCampaigns, testCampaign]);

  // Campaigns the board is not showing: running in the range but with no ad
  // young enough for the age cut, or not running in the range at all.
  const otherCampaigns = useMemo<OtherCampaign[]>(() => {
    const showing = new Set(testCampaigns);
    const inRange = new Set(scoped.map((a) => a.campaign).filter(Boolean) as string[]);
    const out: OtherCampaign[] = [];
    for (const c of inRange) if (!showing.has(c)) out.push({ name: c, hint: "older ads only" });
    for (const c of allCampaigns) {
      if (showing.has(c.name) || inRange.has(c.name)) continue;
      const n = tab === "wl" ? c.partnership_ads : c.ads;
      if (n === 0) continue;
      out.push({ name: c.name, hint: `not running · ${n} ad${n === 1 ? "" : "s"}` });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [testCampaigns, scoped, allCampaigns, tab]);

  async function pickTestCampaign(name: string) {
    setJumpError(null);
    setTestAdset("All ad sets");
    if (name === "All campaigns" || testCampaigns.includes(name)) {
      setTestCampaign(name);
      return;
    }
    // Running in this range, just hidden by the age cut: lift the cut.
    if (scoped.some((a) => a.campaign === name)) {
      setLaunchWindow("all");
      setTestCampaign(name);
      return;
    }
    // Not running in this range: move the dates to when it last spent.
    setJumpBusy(true);
    try {
      const r = await fetch(`/api/ads/campaigns?name=${encodeURIComponent(name)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't look up that campaign");
      if (!d.last) {
        setJumpError(
          `No spend is stored for “${name}”${data?.data_since ? ` (history starts ${data.data_since})` : ""}.`,
        );
        return;
      }
      // Its final 90 days at most: long enough to judge an ad, short enough to load quickly.
      const cap = new Date(`${d.last}T00:00:00Z`);
      cap.setUTCDate(cap.getUTCDate() - 89);
      const capDay = cap.toISOString().slice(0, 10);
      const start = d.first && d.first > capDay ? d.first : capDay;
      setJump({ campaign: name, back: jump?.back ?? range, backWindow: jump?.backWindow ?? launchWindow });
      returnToTests.current = true;
      setRange({ start, end: d.last, preset: "custom" });
      setPage(0);
      setLaunchWindow("all");
      setTestCampaign(name);
    } catch (e) {
      setJumpError(e instanceof Error ? e.message : "Couldn't look up that campaign");
    } finally {
      setJumpBusy(false);
    }
  }

  const anyAge = launchWindow === "all";
  // Ad age is counted back from the END of the selected range, not from today.
  const rangeEndsToday = range.end >= new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const launchedPhrase = anyAge
    ? ""
    : rangeEndsToday
      ? `in the last ${launchWindow} days`
      : `in the ${launchWindow} days up to ${range.end}`;
  const adsetQuery = testAdsetQuery.trim().toLowerCase();
  const testAdsets = useMemo(
    () =>
      Array.from(
        new Set(
          tests.ads
            .filter((a) => testCampaign === "All campaigns" || a.campaign === testCampaign)
            .filter((a) => !adsetQuery || (a.adset || "").toLowerCase().includes(adsetQuery))
            .map((a) => a.adset)
            .filter(Boolean) as string[],
        ),
      ).sort(),
    [tests, testCampaign, adsetQuery],
  );

  const testAds = useMemo(() => {
    const blended = tests.benchmark.roas ?? summary.cur.roas;
    const rows = [...tests.ads]
      .filter((a) => testCampaign === "All campaigns" || a.campaign === testCampaign)
      .filter((a) => testAdset === "All ad sets" || a.adset === testAdset)
      .filter((a) => !adsetQuery || (a.adset || "").toLowerCase().includes(adsetQuery));
    // Spend-first by default, not newest-first: newest-first fills the board
    // with same-day ads carrying no signal yet.
    if (testSort === "name") {
      rows.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    } else if (testSort === "days") {
      rows.sort((a, b) => (b.days_live ?? -1) - (a.days_live ?? -1));
    } else if (testSort === "cpa") {
      rows.sort((a, b) => (a.cpa ?? Infinity) - (b.cpa ?? Infinity));
    } else {
      rows.sort((a, b) => (b[testSort] ?? -Infinity) - (a[testSort] ?? -Infinity));
    }
    return rows.map((a) => ({ ad: a, status: launchStatus(a, blended) }));
  }, [tests, summary.cur.roas, testCampaign, testAdset, adsetQuery, testSort]);

  function switchTestView(v: TestView) {
    setTestView(v);
    try {
      localStorage.setItem(TEST_VIEW_KEY, v);
    } catch {
      // Private window or blocked storage — the toggle still works for this visit.
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter((a) => {
      if (tab === "all" && scope !== "All") {
        if (scope === "Partnership" && !a.partnership) return false;
        if (scope === "Non-partnership" && a.partnership) return false;
      }
      if (campaign !== "All campaigns" && a.campaign !== campaign) return false;
      if (creator !== "All creators" && a.handle !== creator) return false;
      if (q && !`${a.name || ""} ${a.campaign || ""} ${a.handle || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [scoped, tab, scope, campaign, creator, query]);

  const sortedTable = useMemo(() => {
    const rows = [...filtered];
    if (tableSort === "name") {
      rows.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    } else if (tableSort === "cpa") {
      // Cost sorts ascending — cheapest first is the useful order.
      rows.sort((a, b) => (a.cpa ?? Infinity) - (b.cpa ?? Infinity));
    } else {
      rows.sort((a, b) => (b[tableSort] ?? -Infinity) - (a[tableSort] ?? -Infinity));
    }
    return rows;
  }, [filtered, tableSort]);

  const pageRows = sortedTable.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE);
  const maxPage = Math.max(0, Math.ceil(sortedTable.length / ROWS_PER_PAGE) - 1);

  const summaryTiles: MetricKey[] = ["spend", "revenue", "roas", "purchases", "cpa", "aov"];

  return (
    <div>
      <div className="flex items-end justify-between gap-3 flex-wrap mb-5">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Ad performance</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {tab === "all"
              ? "Every ad in the account, with the creative attached to the numbers."
              : "Partnership ads only, compared against brand ads."}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <DateRangePicker value={range} onChange={changeRange} />
          {data && (
            <span className="text-xs text-gray-400 whitespace-nowrap">
              vs {data.previous.start} – {data.previous.end}
            </span>
          )}
        </div>
      </div>

      <div className="mb-5">
        <SegmentedControl
          value={tab}
          onChange={(v) => switchTab(v)}
          options={[{ value: "all" as Tab, label: "All ads" }, { value: "wl" as Tab, label: "Whitelisting" }]}
        />
      </div>

      {error && (
        <div className="bg-white border border-amber-200 rounded-lg px-4 py-3 mb-4 text-sm text-amber-700">
          Couldn&apos;t load performance data: {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 text-sm text-gray-400 py-24">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading performance…
        </div>
      ) : scoped.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-lg py-16 text-center text-sm text-gray-500">
          No ads delivered in this range.
        </div>
      ) : (
        <>
          {/* ── Summary ───────────────────────────────────────────────── */}
          <div className="bg-white border border-gray-200 rounded-lg grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 mb-4">
            {summaryTiles.map((k, i) => (
              <div key={k} className={`px-5 py-4 ${i > 0 ? "lg:border-l border-gray-100" : ""}`}>
                <Label>{METRIC_LABEL[k]}</Label>
                <div className="text-[22px] font-semibold text-gray-900 mt-1 tabular-nums">
                  {formatMetric(k, summary.cur[k])}
                </div>
                {/* The prior-period figure is drawn from the same partial history
                    as the delta, so it is hidden alongside it rather than left
                    standing as an apparently solid number. */}
                {showDeltas && (
                  <div className="flex items-center gap-2 mt-0.5">
                    <Delta metric={k} current={summary.curComparable[k]} prev={summary.comparable > 0 ? summary.prev[k] : null} show />
                    <span className="text-[11px] text-gray-400">
                      from {formatMetric(k, summary.prev[k])}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>

          {purchasesApprox && (
            <p className="text-[11px] text-gray-400 mb-4 -mt-2">
              Purchase counts are missing for {((data?.purchases_unknown_share ?? 0) * 100).toFixed(2)}% of
              spend in this range, so Purchases, CPA and AOV are marginally understated.
            </p>
          )}

          {!purchasesKnown && (
            <div className="bg-white border border-gray-200 rounded-lg px-4 py-3 mb-4 text-[13px] text-gray-600">
              <span className="font-medium text-gray-900">Purchases, CPA and AOV unavailable for this range.</span>{" "}
              {(((data?.purchases_unknown_share ?? 0) * 100).toFixed(0))}% of spend in this range predates
              purchase-count tracking — that history was backfilled from a table which stored revenue but not
              order counts. Spend, revenue, ROAS and link CTR are complete throughout.
            </div>
          )}

          {!showDeltas && (
            <div className="bg-white border border-gray-200 rounded-lg px-4 py-3 mb-4 text-[13px] text-gray-600">
              <span className="font-medium text-gray-900">Trends hidden.</span>{" "}
              Stored performance history begins {data?.data_since}, which is after this range&apos;s
              comparison period ({data?.previous.start} – {data?.previous.end}) starts. Comparing a full
              period against a partial one would overstate every change, so deltas are suppressed until
              enough history accumulates.
            </div>
          )}

          {showDeltas && summary.newCount > 0 && (
            <p className="text-[11px] text-gray-400 mb-6 -mt-2">
              Trends compare {summary.comparable} ad{summary.comparable === 1 ? "" : "s"} that ran in both
              periods; {summary.newCount} launched in this range and are excluded from the comparison, so
              the totals above will not equal the sum of the deltas.
            </p>
          )}

          {/* ── Whitelisting vs Brand ─────────────────────────────────── */}
          {tab === "wl" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
              {compare.map((c) => (
                <div key={c.title} className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                  <div className={`h-1 ${c.accent}`} />
                  <div className="px-5 py-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold text-gray-900">{c.title}</h3>
                      <span className="text-[11px] text-gray-500">
                        {c.count} ads · {money(c.cur.revenue)} returned
                      </span>
                    </div>
                    <div className="mt-3 h-2 bg-gray-100 rounded-full overflow-hidden">
                      <div className={`h-full ${c.accent} rounded-full`} style={{ width: `${c.share}%` }} />
                    </div>
                    <p className="text-[11px] text-gray-500 mt-1.5">
                      {c.share.toFixed(0)}% of total account spend
                    </p>
                    <div className="grid grid-cols-4 gap-3 mt-4">
                      {(["spend", "roas", "ctr", "cpa"] as MetricKey[]).map((k) => (
                        <div key={k}>
                          <Label>{METRIC_LABEL[k]}</Label>
                          <div className="text-base font-semibold text-gray-900 mt-0.5 tabular-nums">
                            {formatMetric(k, c.cur[k])}
                          </div>
                          <Delta metric={k} current={c.cur[k]} prev={c.prev[k]} show={showDeltas} />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* ── Top performing ────────────────────────────────────────── */}
          <section className="mb-8">
            <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Top performing ads</h2>
                <p className="text-xs text-gray-500 mt-0.5">Ranked by {METRIC_LABEL[sort].toLowerCase()}.</p>
              </div>
              <SegmentedControl
                value={sort}
                onChange={setSort}
                options={[
                  { value: "spend" as SortKey, label: "Top spending" },
                  { value: "ctr" as SortKey, label: "Link CTR" },
                  { value: "roas" as SortKey, label: "ROAS" },
                ]}
              />
            </div>
            {/* Compact rows: creative on the left, numbers on one line. The old
                tall cards put two ads on a screen; this fits the whole ranking. */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {topAds.map((ad, i) => (
                <div key={ad.ad_id} className="bg-white border border-gray-200 rounded-lg p-3 flex gap-3 min-w-0">
                  <div className="relative flex-shrink-0">
                    <Thumb ad={ad} onOpen={() => setPreviewAd(ad)} className="w-[68px] h-[88px] rounded-md" />
                    <span className="absolute top-1 left-1 w-5 h-5 rounded bg-white/90 text-[11px] font-bold text-gray-900 flex items-center justify-center">
                      {i + 1}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-2 min-w-0">
                        {canScale && <SelectBox checked={isSelected(ad.ad_id)} onChange={() => toggleSelected(ad)} />}
                        <p className="text-[13px] font-semibold text-gray-900 truncate flex-1 min-w-0" title={ad.name || undefined}>
                          {ad.name || "Untitled ad"}
                        </p>
                        <span className="flex items-center gap-1.5 flex-shrink-0">
                          <ScaledBadge scaled={ad.scaled} />
                          {canScale && <ScaleButton compact again={!!ad.scaled} onClick={() => scaleOne(ad)} />}
                        </span>
                      </div>
                      <p className="text-[11px] text-gray-400 truncate mt-0.5" title={ad.hook || undefined}>
                        {ad.handle ? `@${ad.handle}` : "Brand ad"}
                        {ad.format ? ` · ${ad.format}` : ""}
                        {ad.campaign ? ` · ${ad.campaign}` : ""}
                      </p>
                    </div>
                    <div className="flex items-end gap-x-5 gap-y-1 flex-wrap mt-2">
                      <div>
                        <Label>{METRIC_LABEL[sort]}</Label>
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-lg leading-6 font-semibold text-gray-900 tabular-nums">
                            {formatMetric(sort, ad[sort])}
                          </span>
                          <Delta metric={sort} current={ad[sort]} prev={ad.prev?.[sort] ?? null} show={showDeltas} />
                        </div>
                      </div>
                      {CARD_METRICS.filter((k) => k !== sort).map((k) => (
                        <div key={k}>
                          <Label>{METRIC_LABEL[k]}</Label>
                          <div className="text-[13px] leading-6 font-semibold text-gray-900 tabular-nums">
                            {formatMetric(k, ad[k])}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* ── Creators ──────────────────────────────────────────────── */}
          {tab === "wl" && creatorRows.length > 0 && (
            <section className="mb-8">
              <h2 className="text-base font-semibold text-gray-900 mb-3">Creators</h2>
              <div className="bg-white border border-gray-200 rounded-lg px-5">
                {creatorRows.map((row, idx) => {
                  const open = openCreator === row.handle;
                  return (
                    <div key={row.handle} className={idx > 0 ? "border-t border-gray-100" : ""}>
                      <button
                        onClick={() => setOpenCreator(open ? null : row.handle)}
                        className="w-full py-4 flex items-center gap-4 text-left"
                      >
                        <div className="w-[170px] min-w-0">
                          <p className="text-[13px] font-semibold text-gray-900 truncate">@{row.handle}</p>
                          <p className="text-[11px] text-gray-500">{row.ads.length} ads</p>
                        </div>
                        <div className="flex-1 min-w-0 hidden lg:block">
                          <div className="h-2 bg-gray-100 rounded-full overflow-hidden max-w-md">
                            <div className="h-full bg-gray-900 rounded-full" style={{ width: `${row.index}%` }} />
                          </div>
                          <p className="text-[11px] text-gray-500 mt-1 truncate">
                            {money(row.current.spend)} spent returning {money(row.current.revenue)} — index {row.index}
                          </p>
                        </div>
                        <div className="grid grid-cols-4 gap-4 w-[380px]">
                          {(["spend", "roas", "ctr", "purchases"] as MetricKey[]).map((k) => (
                            <div key={k}>
                              <Label>{METRIC_LABEL[k]}</Label>
                              <div className="text-[15px] font-semibold text-gray-900 tabular-nums">
                                {formatMetric(k, row.current[k])}
                              </div>
                              {/* Delta on its own line — beside the value these collide. */}
                              <Delta metric={k} current={row.current[k]} prev={row.comparable > 0 ? row.previous[k] : null} show={showDeltas} />
                            </div>
                          ))}
                        </div>
                        {open ? (
                          <ChevronDown className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        )}
                      </button>
                      {open && (
                        <div className="pb-4 pl-4 space-y-2">
                          {[...row.ads].sort((a, b) => b.spend - a.spend).slice(0, 4).map((ad) => (
                            <div key={ad.ad_id} className="flex items-center gap-3">
                              <Thumb ad={ad} onOpen={() => setPreviewAd(ad)} className="w-7 h-9 rounded" />
                              <span className="text-xs text-gray-700 truncate flex-1 min-w-0">
                                {ad.name || "Untitled ad"}
                              </span>
                              <div className="grid grid-cols-4 gap-4 w-[380px] text-xs text-gray-600 tabular-nums">
                                {(["spend", "roas", "ctr", "purchases"] as MetricKey[]).map((k) => (
                                  <span key={k}>{formatMetric(k, ad[k])}</span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ── New ad tests ──────────────────────────────────────────── */}
          <section ref={testsRef} className="mb-8 scroll-mt-4">
            <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">
                  {anyAge
                    ? tab === "wl" ? "Creator ads in this range" : "Ads in this range"
                    : tab === "wl" ? "New creator ads" : "New ad tests"}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {anyAge
                    ? "Every ad that ran in the date range, new or old, including ones now paused."
                    : `Launched ${launchedPhrase}, against everything older.`}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <SegmentedControl
                  value={testView}
                  onChange={(v) => switchTestView(v as TestView)}
                  options={[
                    { value: "cards", label: "Cards" },
                    { value: "list", label: "List" },
                  ]}
                />
                {/* The same range as the page header, repeated here because this is
                    where ads get picked and the header is scrolled out of view. */}
                <DateRangePicker value={range} onChange={(r) => { returnToTests.current = true; changeRange(r); }} />
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] text-gray-500">Launched</span>
                  <SegmentedControl
                    value={String(launchWindow)}
                    onChange={(v) => setLaunchWindow(v === "all" ? "all" : (Number(v) as LaunchWindow))}
                    options={[
                      { value: "7", label: "7 days" },
                      { value: "14", label: "14 days" },
                      { value: "30", label: "30 days" },
                      { value: "all", label: "Any time" },
                    ]}
                  />
                </div>
              </div>
            </div>

            {jump && jump.campaign === testCampaign && (
              <p className="text-[12px] text-gray-600 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-3">
                This campaign isn&apos;t running now, so the dates moved to{" "}
                <span className="font-medium text-gray-900">{formatSpan(range.start, range.end)}</span>, the last
                stretch it spent. The whole page is showing that period.
                <button
                  onClick={() => {
                    returnToTests.current = true;
                    setRange(jump.back);
                    setLaunchWindow(jump.backWindow);
                    setTestCampaign("All campaigns");
                    setTestAdset("All ad sets");
                    setPage(0);
                    setJump(null);
                  }}
                  className="ml-2 text-gray-900 underline underline-offset-2"
                >
                  Go back
                </button>
              </p>
            )}
            {jumpError && <p className="text-[12px] text-amber-700 mb-3">{jumpError}</p>}

            {(tests.ads.length > 0 || otherCampaigns.length > 0) && (
              <div className="flex items-center gap-2 flex-wrap mb-3">
                <CampaignPicker
                  value={testCampaign}
                  shown={testCampaigns}
                  others={otherCampaigns}
                  busy={jumpBusy}
                  onPick={pickTestCampaign}
                />
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                  <input
                    value={testAdsetQuery}
                    onChange={(e) => {
                      setTestAdsetQuery(e.target.value);
                      setTestAdset("All ad sets");
                    }}
                    placeholder="Ad set name contains… e.g. between hours"
                    className="border border-gray-200 rounded-lg pl-8 pr-2.5 py-1.5 text-[13px] bg-white w-[280px]"
                  />
                </div>
                <select
                  value={testAdset}
                  onChange={(e) => setTestAdset(e.target.value)}
                  className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-[13px] bg-white max-w-[320px] truncate"
                >
                  <option>All ad sets</option>
                  {testAdsets.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
                {(testCampaign !== "All campaigns" || testAdset !== "All ad sets" || adsetQuery) && (
                  <span className="text-[12px] text-gray-500">
                    {testAds.length} of {tests.ads.length} {anyAge ? "ads" : "new ads"}
                    {adsetQuery && ` in ${testAdsets.length} ad set${testAdsets.length === 1 ? "" : "s"}`}
                    <button
                      onClick={() => {
                        setTestCampaign("All campaigns");
                        setTestAdset("All ad sets");
                        setTestAdsetQuery("");
                      }}
                      className="ml-2 text-gray-900 underline underline-offset-2"
                    >
                      Clear
                    </button>
                  </span>
                )}
              </div>
            )}

            {tests.ads.length === 0 ? (
              // Never render nothing. An empty window is a real answer — "no new
              // ads launched" — and silently hiding the section reads as a bug.
              <div className="bg-white border border-gray-200 rounded-lg py-10 text-center">
                <p className="text-sm text-gray-600">
                  {anyAge
                    ? `No ${tab === "wl" ? "creator " : ""}ads ran in this date range.`
                    : `No ${tab === "wl" ? "creator " : ""}ads launched ${launchedPhrase}.`}
                </p>
                {!anyAge && (
                  <button
                    onClick={() => setLaunchWindow(launchWindow === 7 ? 14 : launchWindow === 14 ? 30 : "all")}
                    className="text-[13px] text-gray-900 underline underline-offset-2 mt-1.5"
                  >
                    {launchWindow === 30 ? "Show ads of any age" : `Try ${launchWindow === 7 ? 14 : 30} days`}
                  </button>
                )}
                {tests.undated > 0 && (
                  <p className="text-[11px] text-gray-400 mt-2">
                    {tests.undated} ad{tests.undated === 1 ? " has" : "s have"} no launch date stored and
                    can&apos;t be aged.
                  </p>
                )}
              </div>
            ) : (
              <>
                {/* How the new cohort is doing versus the established one. */}
                <div className="bg-white border border-gray-200 rounded-lg px-5 py-4 mb-4">
                  <div className="flex items-baseline justify-between gap-3 flex-wrap">
                    <p className="text-[13px] text-gray-900">
                      <span className="font-semibold">{tests.ads.length}</span> {anyAge ? "ad" : "new ad"}
                      {tests.ads.length === 1 ? "" : "s"} from{" "}
                      <span className="font-semibold">{tests.creatorCount}</span> creator
                      {tests.creatorCount === 1 ? "" : "s"}
                      {tests.newCreators.length > 0 && (
                        <>
                          {" · "}
                          <span className="text-indigo-700 font-semibold">
                            {tests.newCreators.length} brand new
                          </span>
                        </>
                      )}
                    </p>
                    {!anyAge && (
                      <p className="text-[11px] text-gray-400">
                        compared against {formatMetric("spend", tests.benchmark.spend)} on established ads
                      </p>
                    )}
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
                    {(["spend", "roas", "ctr", "cpa"] as MetricKey[]).map((k) => {
                      const mine = tests.metrics[k];
                      const base = tests.benchmark[k];
                      // Rates and costs compare meaningfully against the
                      // established cohort; spend does not (new ads have simply
                      // had less time to spend), so it stays informational.
                      const comparable = !anyAge && k !== "spend" && mine != null && base != null;
                      return (
                        <div key={k}>
                          <Label>{METRIC_LABEL[k]}</Label>
                          <div className="text-lg font-semibold text-gray-900 mt-0.5 tabular-nums">
                            {formatMetric(k, mine)}
                          </div>
                          {comparable ? (
                            <div className="flex items-baseline gap-1.5">
                              <Delta metric={k} current={mine} prev={base} />
                              <span className="text-[11px] text-gray-400">
                                vs {formatMetric(k, base)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-gray-400">
                              {k === "spend" ? "in this range" : anyAge ? "" : "—"}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {tests.undated > 0 && (
                    <p className="text-[11px] text-gray-400 mt-3">
                      {tests.undated} ad{tests.undated === 1 ? "" : "s"} in range {tests.undated === 1 ? "has" : "have"} no
                      stored launch date and {tests.undated === 1 ? "is" : "are"} excluded here.
                    </p>
                  )}
                </div>

                {/* Creators whose FIRST ad landed in this window. */}
                {tests.newCreators.length > 0 && (
                  <div className="bg-white border border-gray-200 rounded-lg px-5 py-4 mb-4">
                    <h3 className="text-[13px] font-semibold text-gray-900">
                      First ads from new creators
                    </h3>
                    <p className="text-[11px] text-gray-500 mt-0.5 mb-3">
                      Nothing of theirs ran before this window.
                    </p>
                    <div className="space-y-3">
                      {tests.newCreators.map((c) => (
                        <div key={c.handle} className="flex items-center gap-4 flex-wrap">
                          <div className="w-[190px] min-w-0">
                            <p className="text-[13px] font-semibold text-indigo-700 truncate">@{c.handle}</p>
                            <p className="text-[11px] text-gray-500">
                              {c.ads.length} ad{c.ads.length === 1 ? "" : "s"} · first {c.daysSinceFirst}d ago
                            </p>
                          </div>
                          <div className="grid grid-cols-4 gap-4 flex-1 min-w-[300px]">
                            {(["spend", "roas", "ctr", "purchases"] as MetricKey[]).map((k) => (
                              <div key={k}>
                                <Label>{METRIC_LABEL[k]}</Label>
                                <div className="text-sm font-semibold text-gray-900 tabular-nums">
                                  {formatMetric(k, c.metrics[k])}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Every new ad, not just a top handful — this is the test board. */}
                {testView === "list" ? (
                  <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="border-b border-gray-100">
                          <th
                            onClick={() => setTestSort("name")}
                            className={`px-4 py-2.5 text-[11px] uppercase tracking-wider font-medium cursor-pointer ${
                              testSort === "name" ? "text-gray-900" : "text-gray-500"
                            }`}
                          >
                            Ad {testSort === "name" && "▾"}
                          </th>
                          <th className="px-3 py-2.5 text-[11px] uppercase tracking-wider font-medium text-gray-500">
                            Status
                          </th>
                          <th
                            onClick={() => setTestSort("days")}
                            className={`px-3 py-2.5 text-[11px] uppercase tracking-wider font-medium cursor-pointer whitespace-nowrap ${
                              testSort === "days" ? "text-gray-900" : "text-gray-500"
                            }`}
                          >
                            Running {testSort === "days" && "▾"}
                          </th>
                          {TABLE_COLUMNS.map((k) => (
                            <th
                              key={k}
                              onClick={() => setTestSort(k)}
                              className={`text-right px-3 py-2.5 text-[11px] uppercase tracking-wider font-medium cursor-pointer whitespace-nowrap ${
                                testSort === k ? "text-gray-900" : "text-gray-500"
                              }`}
                            >
                              {METRIC_LABEL[k]} {testSort === k && "▾"}
                            </th>
                          ))}
                          {canScale && <th className="px-3 py-2.5" />}
                        </tr>
                      </thead>
                      <tbody>
                        {testAds.map(({ ad, status }, i) => {
                          const d = deliveryStatus(ad.status);
                          return (
                            <tr key={ad.ad_id} className={`border-b border-gray-50 ${i % 2 ? "bg-gray-50/40" : ""}`}>
                              <td className="px-4 py-2">
                                <div className="flex items-center gap-3">
                                  {canScale && <SelectBox checked={isSelected(ad.ad_id)} onChange={() => toggleSelected(ad)} />}
                                  <Thumb ad={ad} onOpen={() => setPreviewAd(ad)} className="w-9 h-11 rounded" />
                                  <div className="min-w-0">
                                    <p className="text-[13px] text-gray-900 truncate max-w-[260px]">{ad.name || "Untitled ad"}</p>
                                    <p className="text-[11px] text-gray-400 truncate max-w-[260px]">
                                      {ad.adset || ad.campaign || "—"}
                                      {ad.handle ? ` · @${ad.handle}` : ""}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 whitespace-nowrap ${d.className}`}>
                                    {d.label}
                                  </span>
                                  <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 whitespace-nowrap ${status.className}`}>
                                    {status.label}
                                  </span>
                                  <ScaledBadge scaled={ad.scaled} />
                                </div>
                              </td>
                              <td className="px-3 py-2 text-[12px] text-gray-600 whitespace-nowrap tabular-nums">
                                {ad.days_live == null ? "—" : `${ad.days_live}d`}
                              </td>
                              {TABLE_COLUMNS.map((k) => (
                                <td key={k} className="px-3 py-2 text-right">
                                  <div className={`text-[13px] tabular-nums ${testSort === k ? "font-semibold text-gray-900" : "text-gray-700"}`}>
                                    {formatMetric(k, ad[k])}
                                  </div>
                                </td>
                              ))}
                              {canScale && (
                                <td className="px-3 py-2 text-right">
                                  <ScaleButton compact again={!!ad.scaled} onClick={() => scaleOne(ad)} />
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {testAds.length === 0 && (
                      <p className="px-4 py-6 text-center text-[13px] text-gray-500">No new ads match these filters.</p>
                    )}
                  </div>
                ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                  {testAds.map(({ ad, status }) => (
                    <div key={ad.ad_id} className="bg-white border border-gray-200 rounded-lg p-4 flex gap-4">
                      <Thumb ad={ad} onOpen={() => setPreviewAd(ad)} className="w-[88px] h-[110px] rounded-md" />
                      <div className="flex-1 min-w-0 flex flex-col">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {canScale && <SelectBox checked={isSelected(ad.ad_id)} onChange={() => toggleSelected(ad)} />}
                            <p className="text-[13px] font-semibold text-gray-900 truncate">
                              {ad.name || "Untitled ad"}
                            </p>
                          </div>
                          <span
                            className={`text-[10px] font-semibold rounded-full px-2 py-0.5 whitespace-nowrap ${status.className}`}
                          >
                            {status.label}
                          </span>
                        </div>
                        <p className="text-[11px] text-gray-400 truncate mt-0.5">
                          {ad.campaign || "—"}
                          {ad.adset ? ` › ${ad.adset}` : ""}
                        </p>
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          {(() => {
                            const d = deliveryStatus(ad.status);
                            return (
                              <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 ${d.className}`}>
                                {d.label}
                              </span>
                            );
                          })()}
                          <span className="text-[11px] text-gray-500">{runningFor(ad)}</span>
                          {ad.handle && <span className="text-[11px] text-indigo-700">@{ad.handle}</span>}
                          <ScaledBadge scaled={ad.scaled} />
                        </div>
                        {canScale && (
                          <div className="mt-2">
                            <ScaleButton compact again={!!ad.scaled} onClick={() => scaleOne(ad)} />
                          </div>
                        )}
                        <div className="grid grid-cols-4 gap-2 mt-auto pt-3">
                          {(["spend", "roas", "ctr", "purchases"] as MetricKey[]).map((k) => (
                            <div key={k}>
                              <Label>{k === "purchases" ? "Purch." : METRIC_LABEL[k]}</Label>
                              <div className="text-sm font-semibold text-gray-900 tabular-nums">
                                {formatMetric(k, ad[k])}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                )}
              </>
            )}
          </section>

          {/* ── Table ─────────────────────────────────────────────────── */}
          <section>
            <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
              <h2 className="text-base font-semibold text-gray-900">
                {tab === "wl" ? "All whitelisting ads" : "All ads"}
              </h2>
              {tab === "all" && (
                <SegmentedControl
                  value={scope}
                  onChange={(v) => { setScope(v); setPage(0); }}
                  options={[
                    { value: "All" as Scope, label: "All" },
                    { value: "Partnership" as Scope, label: "Partnership" },
                    { value: "Non-partnership" as Scope, label: "Non-partnership" },
                  ]}
                />
              )}
            </div>

            <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); setPage(0); }}
                    placeholder="Search ads, campaigns, creators"
                    className="w-full h-9 pl-9 pr-3 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-gray-900"
                  />
                </div>
                <select
                  value={campaign}
                  onChange={(e) => { setCampaign(e.target.value); setPage(0); }}
                  className="h-9 px-3 border border-gray-200 rounded-lg text-sm text-gray-700 bg-white max-w-[220px]"
                >
                  <option>All campaigns</option>
                  {(data?.campaigns || []).map((c) => <option key={c}>{c}</option>)}
                </select>
                {tab === "wl" && (
                  <select
                    value={creator}
                    onChange={(e) => { setCreator(e.target.value); setPage(0); }}
                    className="h-9 px-3 border border-gray-200 rounded-lg text-sm text-gray-700 bg-white"
                  >
                    <option>All creators</option>
                    {(data?.creators || []).map((c) => <option key={c}>{c}</option>)}
                  </select>
                )}
                <button
                  onClick={() => { setQuery(""); setCampaign("All campaigns"); setCreator("All creators"); setScope("All"); setPage(0); }}
                  className="text-[13px] text-gray-500 hover:text-gray-900 px-2"
                >
                  Reset
                </button>
              </div>

              {/* Horizontal scroll so the trailing numeric columns stay reachable. */}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px]">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th
                        onClick={() => setTableSort("name")}
                        className="text-left px-4 py-2.5 text-[11px] uppercase tracking-wider font-medium text-gray-500 cursor-pointer whitespace-nowrap"
                      >
                        Ad {tableSort === "name" && "▾"}
                      </th>
                      <th className="text-left px-3 py-2.5 text-[11px] uppercase tracking-wider font-medium text-gray-500 whitespace-nowrap">
                        Creator
                      </th>
                      {TABLE_COLUMNS.map((k) => (
                        <th
                          key={k}
                          onClick={() => { setTableSort(k); setPage(0); }}
                          className={`text-right px-3 py-2.5 text-[11px] uppercase tracking-wider font-medium cursor-pointer whitespace-nowrap ${
                            tableSort === k ? "text-gray-900" : "text-gray-500"
                          }`}
                        >
                          {METRIC_LABEL[k]} {tableSort === k && "▾"}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((ad, i) => (
                      <tr key={ad.ad_id} className={`border-b border-gray-50 ${i % 2 ? "bg-gray-50/40" : ""}`}>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-3">
                            {canScale && <SelectBox checked={isSelected(ad.ad_id)} onChange={() => toggleSelected(ad)} />}
                            <span className="text-[11px] text-gray-400 w-6 text-right tabular-nums">
                              {page * ROWS_PER_PAGE + i + 1}
                            </span>
                            <Thumb ad={ad} onOpen={() => setPreviewAd(ad)} className="w-9 h-11 rounded" />
                            <div className="min-w-0">
                              <p className="text-[13px] text-gray-900 truncate max-w-[280px]">{ad.name || "Untitled ad"}</p>
                              <p className="text-[11px] text-gray-400 truncate max-w-[280px]">{ad.campaign || "—"}</p>
                            </div>
                            <div className="ml-auto pl-2 flex items-center gap-1.5">
                              <ScaledBadge scaled={ad.scaled} />
                              {canScale && <ScaleButton compact again={!!ad.scaled} onClick={() => scaleOne(ad)} />}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs">
                          {ad.handle ? (
                            <span className="text-indigo-700">@{ad.handle}</span>
                          ) : (
                            <span className="text-gray-300">—</span>
                          )}
                        </td>
                        {TABLE_COLUMNS.map((k) => (
                          <td key={k} className="px-3 py-2.5 text-right">
                            <div className={`text-[13px] tabular-nums ${tableSort === k ? "font-semibold text-gray-900" : "text-gray-700"}`}>
                              {formatMetric(k, ad[k])}
                            </div>
                            <Delta metric={k} current={ad[k]} prev={ad.prev?.[k] ?? null} show={showDeltas} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-3 flex items-center justify-between">
                <span className="text-xs text-gray-500">
                  {sortedTable.length === 0
                    ? "No ads match these filters."
                    : `${page * ROWS_PER_PAGE + 1}–${Math.min((page + 1) * ROWS_PER_PAGE, sortedTable.length)} of ${sortedTable.length}`}
                </span>
                <div className="flex gap-2">
                  <button
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page === 0}
                    className="px-3 py-1.5 rounded-lg bg-gray-100 text-[13px] text-gray-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                  >
                    Previous
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
                    disabled={page >= maxPage}
                    className="px-3 py-1.5 rounded-lg bg-gray-100 text-[13px] text-gray-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          </section>

          <p className="text-[11px] text-gray-400 mt-4">
            Deltas compare the selected range with the equivalent range immediately before it.
            Figures come from the stored Meta sync, not a live API call. &ldquo;Best&rdquo; rankings ignore ads
            below {MIN_IMPRESSIONS_FOR_RATE.toLocaleString()} impressions (rates) or{" "}
            {money(MIN_SPEND_FOR_RETURN)} spend (return), so a single click cannot top the chart.
          </p>
        </>
      )}

      {canScale && selected.size > 0 && !scaleAds && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 bg-gray-900 text-white rounded-full shadow-lg pl-5 pr-2 py-2 flex items-center gap-3">
          <span className="text-[13px]">
            {selected.size} ad{selected.size === 1 ? "" : "s"} selected
          </span>
          <button
            onClick={() => setScaleAds(Array.from(selected.values()))}
            className="inline-flex items-center gap-1.5 bg-white text-gray-900 rounded-full px-3.5 py-1.5 text-[13px] font-medium hover:bg-gray-100"
          >
            <TrendingUp className="h-3.5 w-3.5" /> Scale to CBO
          </button>
          <button
            onClick={() => setSelected(new Map())}
            className="text-[12px] text-gray-300 hover:text-white pr-2"
          >
            Clear
          </button>
        </div>
      )}

      {previewAd && (
        <MediaPreview
          ad={previewAd}
          onClose={() => setPreviewAd(null)}
          onScale={
            canScale
              ? () => {
                  const ad = previewAd;
                  setPreviewAd(null);
                  scaleOne(ad);
                }
              : undefined
          }
        />
      )}

      {scaleAds && (
        <ScaleToCboDialog
          ads={scaleAds}
          onScaled={(ids, adsetName) =>
            setScaledNow((prev) => {
              const next = new Map(prev);
              for (const id of ids) next.set(id, adsetName);
              return next;
            })
          }
          onClose={() => {
            // A batch that came from the selection clears it on close, so the
            // bar does not reappear offering to scale the same ads again.
            if (scaleAds.length > 1) setSelected(new Map());
            setScaleAds(null);
          }}
        />
      )}
    </div>
  );
}
