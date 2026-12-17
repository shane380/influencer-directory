"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Check, CheckCircle2, Loader2, X } from "lucide-react";
import { IgFeedPreview } from "@/components/ads/ig-feed-preview";
import { IgReelsPreview } from "@/components/ads/ig-reels-preview";
import { IgCarouselPreview } from "@/components/ads/ig-carousel-preview";
import {
  SHARE_FEEDBACK_MAX,
  type PublicShareBatch,
  type ShareDecisions,
} from "@/lib/ad-share";
import type { AdCopy } from "@/types/meta-ads";

type PublicItem = PublicShareBatch["items"][number];

const CTA_LABELS: Record<string, string> = {
  SHOP_NOW: "Shop now",
  LEARN_MORE: "Learn more",
  ORDER_NOW: "Order now",
  GET_OFFER: "Get offer",
  SIGN_UP: "Sign up",
  SUBSCRIBE: "Subscribe",
  CONTACT_US: "Contact us",
};

const handleOf = (label: string | null) => (label || "").trim().replace(/^@+/, "");

function AdCard({
  item,
  index,
  total,
  brand,
  declined,
  feedback,
  onDecision,
  onFeedback,
}: {
  item: PublicItem;
  index: number;
  total: number;
  brand: string;
  declined: boolean;
  feedback: string;
  onDecision: (declined: boolean) => void;
  onFeedback: (text: string) => void;
}) {
  const handle = handleOf(item.sponsorLabel);
  const whitelisted = item.partnership;
  const identityName = whitelisted ? handle || "you" : brand;
  const identitySub = whitelisted ? `Paid partnership · ${brand}` : "Sponsored";
  const copy: AdCopy = { ...item.copy, link: "", urlTags: "" };
  const ctaLabel = CTA_LABELS[item.copy.cta] || "Shop now";

  const cards = item.assets
    .filter((a) => a.role === "card")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const feed = item.assets.find((a) => a.role === "feed") || null;
  const vertical = item.assets.find((a) => a.role === "vertical") || null;
  const hasBoth = !!feed && !!vertical;
  const [placement, setPlacement] = useState<"feed" | "vertical">("feed");
  const showVertical = !cards.length && (hasBoth ? placement === "vertical" : !feed && !!vertical);

  return (
    <section
      className={`bg-white border rounded-2xl p-4 sm:p-5 transition-colors ${
        declined ? "border-red-200" : "border-gray-200"
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <p className="text-[13px] font-semibold text-gray-900 whitespace-nowrap">
          Ad {index + 1} <span className="font-normal text-gray-400">of {total}</span>
        </p>
        {whitelisted ? (
          <span className="text-[11.5px] font-medium rounded-full px-2.5 py-1 bg-violet-50 text-violet-700 border border-violet-200 text-right">
            Whitelisted · runs from {handle ? `@${handle}` : "your account"}
          </span>
        ) : (
          <span className="text-[11.5px] font-medium rounded-full px-2.5 py-1 bg-gray-50 text-gray-600 border border-gray-200 text-right">
            Runs from {brand}&apos;s account
          </span>
        )}
      </div>

      {hasBoth && !cards.length && (
        <div className="flex justify-center mb-3">
          <div className="inline-flex border border-gray-300 rounded-full overflow-hidden text-[12px]">
            <button
              type="button"
              onClick={() => setPlacement("feed")}
              className={`px-3.5 py-1 ${placement === "feed" ? "bg-gray-900 text-white" : "text-gray-500"}`}
            >
              Feed
            </button>
            <button
              type="button"
              onClick={() => setPlacement("vertical")}
              className={`px-3.5 py-1 ${placement === "vertical" ? "bg-gray-900 text-white" : "text-gray-500"}`}
            >
              Stories &amp; Reels
            </button>
          </div>
        </div>
      )}

      <div className={`flex justify-center ${declined ? "opacity-50" : ""}`}>
        {cards.length ? (
          <IgCarouselPreview
            copy={copy}
            ctaLabel={ctaLabel}
            identityName={identityName}
            identitySub={identitySub}
            cards={cards.map((c) => ({
              mediaUrl: c.fileUrl,
              mediaKind: c.kind,
              posterUrl: c.thumbnailUrl,
              headline: c.cardHeadline,
            }))}
          />
        ) : showVertical ? (
          <IgReelsPreview
            copy={copy}
            ctaLabel={ctaLabel}
            identityName={identityName}
            identitySub={identitySub}
            mediaUrl={vertical!.fileUrl}
            mediaKind={vertical!.kind}
            posterUrl={vertical!.thumbnailUrl}
          />
        ) : (
          <IgFeedPreview
            copy={copy}
            ctaLabel={ctaLabel}
            identityName={identityName}
            identitySub={identitySub}
            mediaUrl={feed?.fileUrl || null}
            mediaKind={feed?.kind || null}
            posterUrl={feed?.thumbnailUrl}
          />
        )}
      </div>

      {item.copy.primaryText.trim().length > 125 && (
        <details className="mt-3 text-[13px] text-gray-600">
          <summary className="cursor-pointer text-gray-500">Read the full caption</summary>
          <p className="mt-1.5 whitespace-pre-wrap leading-snug">{item.copy.primaryText}</p>
        </details>
      )}

      <div className="grid grid-cols-2 gap-2 mt-4">
        <button
          type="button"
          onClick={() => onDecision(false)}
          aria-pressed={!declined}
          className={`rounded-lg px-3 py-2.5 text-[13.5px] font-semibold flex items-center justify-center gap-1.5 border transition-colors ${
            !declined
              ? "bg-emerald-600 border-emerald-600 text-white"
              : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50"
          }`}
        >
          <Check className="h-4 w-4" /> Use this ad
        </button>
        <button
          type="button"
          onClick={() => onDecision(true)}
          aria-pressed={declined}
          className={`rounded-lg px-3 py-2.5 text-[13.5px] font-semibold flex items-center justify-center gap-1.5 border transition-colors ${
            declined
              ? "bg-red-600 border-red-600 text-white"
              : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50"
          }`}
        >
          <X className="h-4 w-4" /> Don&apos;t use
        </button>
      </div>

      {declined && (
        <div className="mt-3">
          <label
            htmlFor={`feedback-${item.id}`}
            className="block text-[12.5px] text-gray-600 mb-1"
          >
            Anything you&apos;d like us to know or change?{" "}
            <span className="text-gray-400">Optional</span>
          </label>
          <textarea
            id={`feedback-${item.id}`}
            value={feedback}
            onChange={(e) => onFeedback(e.target.value)}
            maxLength={SHARE_FEEDBACK_MAX}
            rows={3}
            placeholder="e.g. I'd rather not use this clip, or swap the caption"
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-[14px] text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-400"
          />
        </div>
      )}
    </section>
  );
}

export default function AdReviewPage() {
  const { token } = useParams<{ token: string }>();
  const [batch, setBatch] = useState<PublicShareBatch | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [declined, setDeclined] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** True once the choices on screen are the ones saved with the brand. */
  const [sent, setSent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/ad-review/${encodeURIComponent(token)}`);
        if (cancelled) return;
        if (res.status === 404) return setState("missing");
        if (!res.ok) return setState("error");
        const data = (await res.json()) as PublicShareBatch;
        if (cancelled) return;
        const d: Record<string, boolean> = {};
        const f: Record<string, string> = {};
        for (const [id, v] of Object.entries(data.decisions || {})) {
          if (v?.decision === "declined") d[id] = true;
          if (v?.feedback) f[id] = v.feedback;
        }
        setBatch(data);
        setDeclined(d);
        setFeedback(f);
        setSent(!!data.respondedAt);
        setState("ready");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const total = batch?.items.length || 0;
  const declinedCount = useMemo(
    () => (batch ? batch.items.filter((i) => declined[i.id]).length : 0),
    [batch, declined]
  );
  const brand = batch?.brandName?.trim() || "Nama";

  const send = async () => {
    if (!batch || saving) return;
    setSaving(true);
    setSaveError(null);
    const decisions: ShareDecisions = {};
    for (const item of batch.items) {
      const isDeclined = !!declined[item.id];
      decisions[item.id] = {
        decision: isDeclined ? "declined" : "approved",
        feedback: isDeclined ? feedback[item.id]?.trim() || null : null,
      };
    }
    try {
      const res = await fetch(`/api/ad-review/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisions }),
      });
      if (!res.ok) throw new Error();
      setSent(true);
    } catch {
      setSaveError("That didn't send. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  if (state === "loading") {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center text-sm text-gray-400 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </main>
    );
  }
  if (state !== "ready" || !batch) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          <h1 className="text-lg font-semibold text-gray-900">
            {state === "missing" ? "This link is no longer active" : "This page didn't load"}
          </h1>
          <p className="text-sm text-gray-500 mt-1.5">
            {state === "missing"
              ? "Ask your contact at Nama for a new link."
              : "Refresh to try again."}
          </p>
        </div>
      </main>
    );
  }

  const anyWhitelisted = batch.items.some((i) => i.partnership);

  return (
    <main className="min-h-screen bg-gray-50 pb-32">
      <div className="max-w-[460px] mx-auto px-4 pt-8">
        <p className="text-[12px] uppercase tracking-[0.18em] text-gray-400">{brand}</p>
        <h1 className="text-[22px] font-semibold text-gray-900 mt-1 leading-tight">
          Ads for your approval
        </h1>
        <p className="text-[14px] text-gray-600 mt-2 leading-relaxed">
          Here {total === 1 ? "is the ad" : `are the ${total} ads`} we&apos;d like to run
          {batch.title ? ` for ${batch.title}` : ""}. Each one is set to &ldquo;Use this
          ad&rdquo; — tap &ldquo;Don&apos;t use&rdquo; on any you&apos;d rather we skip, then
          send your choices at the bottom.
        </p>
        {anyWhitelisted && (
          <p className="text-[13px] text-gray-500 mt-2 leading-relaxed">
            Ads marked <span className="font-medium text-violet-700">Whitelisted</span> would
            run from your own Instagram account as a paid partnership with {brand}. We&apos;ll
            send the partnership request separately once you&apos;ve approved.
          </p>
        )}

        <div className="space-y-4 mt-6">
          {batch.items.map((item, i) => (
            <AdCard
              key={item.id}
              item={item}
              index={i}
              total={total}
              brand={brand}
              declined={!!declined[item.id]}
              feedback={feedback[item.id] || ""}
              onDecision={(d) => {
                setDeclined((prev) => ({ ...prev, [item.id]: d }));
                setSent(false);
              }}
              onFeedback={(text) => {
                setFeedback((prev) => ({ ...prev, [item.id]: text }));
                setSent(false);
              }}
            />
          ))}
        </div>
      </div>

      <div className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur border-t border-gray-200">
        <div className="max-w-[460px] mx-auto px-4 py-3">
          {saveError && (
            <p role="alert" className="text-[12.5px] text-red-600 mb-2">
              {saveError}
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] text-gray-600 leading-tight">
              <span className="font-semibold text-gray-900">{total - declinedCount}</span> to use
              {declinedCount > 0 && (
                <>
                  {" · "}
                  <span className="font-semibold text-red-600">{declinedCount}</span> not to use
                </>
              )}
            </p>
            {sent ? (
              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-emerald-600 py-2.5">
                <CheckCircle2 className="h-4 w-4" /> Sent — thank you
              </span>
            ) : (
              <button
                type="button"
                onClick={send}
                disabled={saving}
                className="bg-gray-900 text-white rounded-lg px-5 py-2.5 text-[13.5px] font-semibold disabled:opacity-50 flex items-center gap-2 hover:bg-gray-800 transition-colors"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Send my choices
              </button>
            )}
          </div>
          {sent && (
            <p className="text-[12px] text-gray-400 mt-1">
              Changed your mind? Update any ad above and send again.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
