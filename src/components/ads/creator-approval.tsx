"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, Link2, Loader2, RefreshCw, Trash2 } from "lucide-react";
import {
  shareCounts,
  shareItemThumb,
  type ShareBatch,
  type ShareItem,
  type ShareItemInput,
} from "@/lib/ad-share";

function timeAgo(dateStr: string): string {
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Creators get the link on the creator-facing domain; local dev stays local. */
function shareUrl(token: string): string {
  const { hostname, origin } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1";
  return `${local ? origin : "https://creators.namaclo.com"}/ad-review/${token}`;
}

/**
 * Share the current batch with the creator before anything goes to Meta:
 * makes a no-login link showing each ad as it would run (and which are
 * whitelisted), then shows which ads they declined and any note they left.
 */
export function CreatorApproval({
  shareableCount,
  defaultTitle,
  brandName,
  disabled,
  buildItems,
  matchCount,
  onRemove,
}: {
  /** Ads in the batch with media uploaded — what a new link would contain */
  shareableCount: number;
  /** Suggested "who it's for", e.g. the batch's partner handle */
  defaultTitle: string;
  brandName: string | null;
  disabled?: boolean;
  /** Snapshot the batch (rendering any pending video edits first) */
  buildItems: (onStatus: (msg: string) => void) => Promise<ShareItemInput[]>;
  /** How many ads still in the batch correspond to these shared items */
  matchCount: (items: ShareItem[]) => number;
  /** Drop the batch ads that correspond to these shared items */
  onRemove: (items: ShareItem[]) => void;
}) {
  const [batches, setBatches] = useState<ShareBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/ads/share");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load approval links");
      setBatches(data.batches || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load approval links");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const copyLink = async (batch: ShareBatch) => {
    try {
      await navigator.clipboard.writeText(shareUrl(batch.token));
      setCopiedId(batch.id);
      setTimeout(() => setCopiedId((id) => (id === batch.id ? null : id)), 2000);
    } catch {
      setError("Could not copy — open the link and copy it from the address bar");
    }
  };

  const create = async () => {
    const name = title.trim() || defaultTitle.trim();
    if (!name) {
      setError("Say who the link is for");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const items = await buildItems(setStatus);
      if (!items.length) throw new Error("Upload media to at least one ad first");
      setStatus("Creating link…");
      const res = await fetch("/api/ads/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: name, brandName, items }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not create the link");
      const batch: ShareBatch = data.batch;
      setBatches((prev) => [batch, ...prev]);
      setOpenId(batch.id);
      setTitle("");
      copyLink(batch);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the link");
    } finally {
      setCreating(false);
      setStatus("");
    }
  };

  const remove = async (batch: ShareBatch) => {
    if (!window.confirm(`Delete the link for ${batch.title}? It will stop working for them.`)) {
      return;
    }
    setError(null);
    const res = await fetch(`/api/ads/share/${batch.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "Could not delete the link");
      return;
    }
    setBatches((prev) => prev.filter((b) => b.id !== batch.id));
  };

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-gray-900">Creator approval</p>
          <p className="text-[12px] text-gray-500 mt-0.5 max-w-[460px]">
            Send the creator a link to see this batch as it would run, including which ads
            are whitelisted. They mark any they don&apos;t want used. Nothing goes to Meta.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={defaultTitle || "Who it's for, e.g. Yaz's drop"}
            aria-label="Who the link is for"
            disabled={creating}
            className="w-52 border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px]"
          />
          <button
            onClick={create}
            disabled={disabled || creating || shareableCount === 0}
            title={shareableCount === 0 ? "Upload media to at least one ad first" : undefined}
            className="border border-gray-900 text-gray-900 rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-40 flex items-center gap-1.5 hover:bg-gray-50 transition-colors"
          >
            {creating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            {creating
              ? status || "Creating link…"
              : `Create link for ${shareableCount} ad${shareableCount === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-[12px] text-red-600 mt-2">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-[12px] text-gray-400 mt-3 flex items-center gap-1.5">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading links…
        </p>
      ) : (
        batches.length > 0 && (
          <div className="border-t border-gray-100 mt-3 pt-3">
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] uppercase tracking-wide text-gray-400">Links sent</p>
              <button
                onClick={async () => {
                  setRefreshing(true);
                  await load();
                  setRefreshing(false);
                }}
                className="text-[11.5px] text-gray-500 hover:text-gray-800 flex items-center gap-1"
              >
                <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} /> Check for
                replies
              </button>
            </div>
            <ul className="space-y-1.5">
              {batches.map((batch) => {
                const { approved, declined } = shareCounts(batch);
                const open = openId === batch.id;
                const declinedItems = batch.items.filter(
                  (i) => batch.decisions[i.id]?.decision === "declined"
                );
                const removable = batch.respondedAt ? matchCount(declinedItems) : 0;
                return (
                  <li key={batch.id} className="border border-gray-200 rounded-md">
                    <div className="flex items-center gap-2 px-2.5 py-2 flex-wrap">
                      <button
                        onClick={() => setOpenId(open ? null : batch.id)}
                        className="flex items-center gap-1.5 min-w-0 text-left"
                        aria-expanded={open}
                      >
                        {open ? (
                          <ChevronUp className="h-3.5 w-3.5 text-gray-400 flex-shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-gray-400 flex-shrink-0" />
                        )}
                        <span className="text-[12.5px] font-medium text-gray-900 truncate max-w-[200px]">
                          {batch.title}
                        </span>
                        <span className="text-[11.5px] text-gray-400 whitespace-nowrap">
                          {batch.items.length} ad{batch.items.length === 1 ? "" : "s"} ·{" "}
                          {timeAgo(batch.createdAt)}
                        </span>
                      </button>
                      {batch.respondedAt ? (
                        <span
                          className={`text-[11px] font-medium rounded-full px-2 py-0.5 border ${
                            declined
                              ? "bg-red-50 text-red-700 border-red-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }`}
                        >
                          Replied {timeAgo(batch.respondedAt)} · {approved} approved
                          {declined > 0 && ` · ${declined} declined`}
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium rounded-full px-2 py-0.5 border bg-amber-50 text-amber-700 border-amber-200">
                          Waiting for reply
                        </span>
                      )}
                      <div className="ml-auto flex items-center gap-3">
                        <button
                          onClick={() => copyLink(batch)}
                          className="text-[12px] text-gray-600 hover:text-gray-900 flex items-center gap-1"
                        >
                          {copiedId === batch.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" /> Copy link
                            </>
                          )}
                        </button>
                        <a
                          href={`/ad-review/${batch.token}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[12px] text-gray-600 hover:text-gray-900 flex items-center gap-1"
                        >
                          Open <ExternalLink className="h-3 w-3" />
                        </a>
                        <button
                          onClick={() => remove(batch)}
                          className="text-gray-300 hover:text-red-500"
                          aria-label={`Delete the link for ${batch.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {open && (
                      <div className="border-t border-gray-100 px-2.5 py-2">
                        <ul className="space-y-1.5">
                          {batch.items.map((item) => {
                            const d = batch.decisions[item.id];
                            const thumb = shareItemThumb(item);
                            return (
                              <li key={item.id} className="flex items-start gap-2 text-[12.5px]">
                                <div className="w-7 h-7 rounded bg-gray-100 overflow-hidden flex-shrink-0">
                                  {thumb && (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={thumb} alt="" className="w-full h-full object-cover" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-gray-800 truncate">
                                    {item.adName || "Untitled ad"}
                                  </p>
                                  <p className="text-[11.5px] text-gray-400">
                                    {item.partnership
                                      ? `Whitelisted${item.sponsorLabel ? ` · ${item.sponsorLabel}` : ""}`
                                      : "Brand account"}
                                  </p>
                                  {d?.decision === "declined" && d.feedback && (
                                    <p className="text-[12px] text-gray-700 bg-red-50 border border-red-100 rounded px-2 py-1 mt-1 whitespace-pre-wrap">
                                      {d.feedback}
                                    </p>
                                  )}
                                </div>
                                {batch.respondedAt && (
                                  <span
                                    className={`text-[11px] font-medium whitespace-nowrap ${
                                      d?.decision === "declined"
                                        ? "text-red-600"
                                        : "text-emerald-600"
                                    }`}
                                  >
                                    {d?.decision === "declined" ? "Declined" : "Approved"}
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        {removable > 0 && (
                          <button
                            onClick={() => onRemove(declinedItems)}
                            disabled={disabled}
                            className="mt-2.5 text-[12px] font-medium text-red-600 hover:text-red-700 disabled:opacity-40"
                          >
                            Remove {removable} declined ad{removable === 1 ? "" : "s"} from this
                            batch
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )
      )}
    </div>
  );
}
