"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { uploadToR2 } from "@/lib/r2-upload";
import {
  FEED_ASPECT,
  FEED_ASPECTS,
  VERTICAL_ASPECT,
  closeToAspect,
  detectAspect,
  makeVideoThumb,
  matchesAspect,
  sanitizeFileName,
  uploadAdAsset,
} from "@/lib/ad-media";
import { IgCarouselPreview } from "./ig-carousel-preview";
import type {
  AdCopy,
  AdDraft,
  AdProductRef,
  AdsetSummary,
  AdsetTemplate,
  AssetKind,
  AssetRole,
  DraftAsset,
  IgMediaItem,
  LauncherDefaults,
  TargetsResponse,
  TextOverlay,
  VideoEdit,
} from "@/types/meta-ads";
import { IgFeedPreview } from "./ig-feed-preview";
import { IgReelsPreview } from "./ig-reels-preview";
import { IgPostPicker } from "./ig-post-picker";
import { ReviewQueue } from "./review-queue";
import { CropDialog, ratioLabel } from "./crop-dialog";
import { TextOverlayLayer, VideoEditor, newOverlayId } from "./video-editor";
import type { VideoEditorResult } from "./video-editor";
import { canBurnInText, renderEditedVideo } from "@/lib/video-overlay-render";
import { formatTime, newClipId, outputDuration } from "@/lib/video-edit";
import { NewAdsetDialog } from "./new-adset-dialog";
import { CollectionBar, TemplateActions, useTemplateLibrary } from "./copy-templates";
import { PartnerPicker } from "./partner-picker";
import { CreatorApproval } from "./creator-approval";
import type { ShareAsset, ShareItem, ShareItemInput } from "@/lib/ad-share";
import { ProductPicker, productRefKey, productRefLabel } from "./product-picker";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Crop,
  ExternalLink,
  Instagram,
  Loader2,
  Pause,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  UploadCloud,
  X,
} from "lucide-react";

interface SlotState {
  kind: AssetKind;
  fileName: string;
  previewUrl: string;
  uploading: boolean;
  progress: number;
  r2Url: string | null;
  thumbUrl: string | null;
  error: string | null;
  /** Videos only: text to burn in. r2Url stays the clean original. */
  overlays?: TextOverlay[];
  /** Native size of the video, which overlay geometry is relative to */
  frameW?: number;
  frameH?: number;
  /** Videos only: cuts/reorder/mute. Unset = the whole video as uploaded. */
  edit?: VideoEdit;
  /** The last rendered result, reused while `key` still matches */
  rendered?: { key: string; url: string; thumbUrl: string | null } | null;
}

const hasText = (slot: SlotState) => !!(slot.overlays?.length && slot.frameW && slot.frameH);

/** True when the slot's video must be rendered before it ships. */
const needsRender = (slot: SlotState) =>
  slot.kind === "video" && (hasText(slot) || !!slot.edit?.clips.length);

/** Identifies one render: same clean source + same text + same cut = same output. */
const renderKey = (slot: SlotState) =>
  JSON.stringify({
    src: slot.r2Url,
    overlays: hasText(slot) ? slot.overlays : [],
    edit: slot.edit ?? null,
  });

/** Edit fields (text, cuts, last render) that ride along with a feed/vertical slot. */
const slotTextFields = (a: any): Partial<SlotState> => {
  const text = Array.isArray(a?.overlays) && a.overlays.length && a.frameW && a.frameH;
  const edit = Array.isArray(a?.edit?.clips) && a.edit.clips.length > 0;
  if (!text && !edit) return {};
  return {
    ...(text ? { overlays: a.overlays, frameW: a.frameW, frameH: a.frameH } : {}),
    ...(edit ? { edit: a.edit } : {}),
    rendered: a.rendered && typeof a.rendered.url === "string" ? a.rendered : null,
  };
};

/** Sentinel value for the "+ New ad set…" entry in the ad set select. */
const NEW_ADSET_OPTION = "__new_adset__";

type AdPhase = "idle" | "queued" | "working" | "done" | "error";
/** "post" promotes an existing organic IG post instead of uploaded media. */
type AdFormat = "single" | "carousel" | "post";

interface CardState {
  cardId: string;
  slot: SlotState;
  /** Optional 9:16 variant for stories/reels (all cards or none) */
  vertical: SlotState | null;
  headline: string;
  link: string;
}

interface AdState {
  localId: string;
  adName: string;
  /**
   * True while the name is generated from the ad itself
   * ("@handle // video // file"); typing a name turns it off, clearing the
   * field turns it back on.
   */
  adNameAuto: boolean;
  partnership: boolean;
  sponsorId: string;
  sponsorLabel: string;
  format: AdFormat;
  feed: SlotState | null;
  /**
   * Feed slot ratio (width / height): 1 for square, 4/5 for portrait. Sets
   * the crop target for new uploads; snaps to whatever ratio a dropped or
   * reloaded creative already has.
   */
  feedAspect: number;
  vertical: SlotState | null;
  cards: CardState[];
  /** Carousel: let Meta reorder cards (multi_share_optimized) */
  letMetaOrder: boolean;
  /** format === "post": the organic post being promoted */
  igPost: IgMediaItem | null;
  copy: AdCopy;
  phase: AdPhase;
  phaseMsg: string;
  metaAdId: string | null;
}

interface Preset {
  name: string;
  copy: AdCopy;
}

const PRESETS_KEY = "adsLauncher.presets.v1";
// v2: v1 drafts could contain already-published ads (saved before the
// done-ads exclusion existed), so they're deliberately abandoned.
const DRAFT_KEY = "adsLauncher.draft.v2";
// Batches set aside (e.g. while a creator reviews them) so a new one can be
// started. Same browser-local storage as the autosaved draft.
const PARKED_KEY = "adsLauncher.parked.v1";

interface ParkedBatch {
  id: string;
  name: string;
  savedAt: string;
  campaignId: string;
  adsetId: string;
  ads: any[];
}

const emptyCopy = (defaults?: LauncherDefaults | null): AdCopy => ({
  primaryText: "",
  headline: "",
  // Default per Daisy: "nama" for brand visibility; tailor per ad as needed.
  description: "nama",
  link: defaults?.suggestedLink || "",
  cta: "SHOP_NOW",
  urlTags: defaults?.suggestedUrlTags || "",
});

let idCounter = 0;
const nextId = () => `ad-${Date.now()}-${idCounter++}`;

const stripExt = (fileName: string) => fileName.replace(/\.[^.]+$/, "");

/**
 * The ad's automatic name: "@handle // video // file // Product, Product" —
 * the partner handle (whitelisting ads only), the media type (video, image,
 * carousel or post), the uploaded file's name, then the products the ad
 * promotes (title + colour, comma-separated). Products go last so the
 * descriptive part of the name reads first in Ads Manager; the inventory app
 * splits on " // " and checks every segment, so position doesn't matter to
 * it. Empty until there is media to name.
 */
function autoAdName(ad: AdState): string {
  let media: string | null = null;
  let source: string | null = null;
  if (ad.format === "carousel") {
    if (ad.cards.length) {
      media = "carousel";
      source = stripExt(ad.cards[0].slot.fileName);
    }
  } else if (ad.format === "post") {
    if (ad.igPost) {
      media = "post";
      source = (ad.igPost.timestamp || "").slice(0, 10) || null;
    }
  } else {
    const slot = ad.feed || ad.vertical;
    if (slot) {
      media = slot.kind;
      source = stripExt(slot.fileName);
    }
  }
  if (!media) return "";
  const parts: string[] = [];
  const handle = ad.partnership && ad.format !== "post" ? ad.sponsorLabel.trim() : "";
  if (handle) parts.push(handle);
  parts.push(media);
  if (source) parts.push(source);
  const products = (ad.copy.products || []).map(productRefLabel).filter(Boolean);
  if (products.length) parts.push(products.join(", "));
  return parts.join(" // ");
}

/** The thumbnail shown for an ad in the batch strip and the "Same as" chips. */
function adThumb(ad: AdState): string | null {
  if (ad.format === "post") return ad.igPost?.thumbnailUrl || ad.igPost?.mediaUrl || null;
  if (ad.feed) {
    return ad.feed.kind === "image" ? ad.feed.previewUrl : ad.feed.thumbUrl || ad.feed.previewUrl;
  }
  return ad.cards[0]?.slot.previewUrl || null;
}

/**
 * Stable identity of an ad's media (survives a refresh, unlike localId) —
 * how a creator's reply on a shared batch is matched back to its ad.
 */
function adMediaKey(ad: AdState): string | null {
  if (ad.format === "post") return ad.igPost ? `post:${ad.igPost.id}` : null;
  if (ad.format === "carousel") return ad.cards[0]?.slot.r2Url || null;
  return ad.feed?.r2Url || ad.vertical?.r2Url || null;
}

/** True when the ad has media a creator could be shown. */
function isShareable(ad: AdState): boolean {
  if (ad.phase === "done" || !adMediaKey(ad)) return false;
  if (ad.format === "carousel") return !ad.cards.some((c) => c.slot.uploading);
  if (ad.format === "single") return !ad.feed?.uploading && !ad.vertical?.uploading;
  return true;
}

/** Order-independent identity of a product selection, to spot ads tagged alike. */
function productSetKey(products: AdProductRef[]): string {
  return products.map(productRefKey).sort().join("|");
}

function newAd(defaults?: LauncherDefaults | null): AdState {
  return {
    localId: nextId(),
    adName: "",
    adNameAuto: true,
    partnership: false,
    sponsorId: "",
    sponsorLabel: "",
    format: "single",
    feed: null,
    feedAspect: FEED_ASPECT,
    vertical: null,
    cards: [],
    letMetaOrder: false,
    igPost: null,
    copy: emptyCopy(defaults),
    phase: "idle",
    phaseMsg: "",
    metaAdId: null,
  };
}

/**
 * Split `n` ads into groups of about `size`. The group count is n / size
 * rounded (halves round down), then the ads are spread evenly, so a small
 * leftover joins the other groups instead of getting an ad set of its own:
 * splitPlan(9, 4) → [4, 5]; splitPlan(10, 4) → [5, 5]; splitPlan(11, 4) → [3, 4, 4].
 */
function splitPlan(n: number, size: number): number[] {
  if (n <= 0) return [];
  if (size <= 0) return [n];
  const groups = Math.max(1, Math.ceil(n / size - 0.5));
  const base = Math.floor(n / groups);
  const extra = n - base * groups;
  return Array.from({ length: groups }, (_, g) => base + (g >= groups - extra ? 1 : 0));
}

/** Which group of `sizes` the item at `index` falls in. */
function groupOfIndex(sizes: number[], index: number): number {
  let end = 0;
  for (let g = 0; g < sizes.length; g++) {
    end += sizes[g];
    if (index < end) return g;
  }
  return Math.max(0, sizes.length - 1);
}

const PUBLISH_GAPS: [number, string][] = [
  [0, "Back to back"],
  [30, "30 s apart"],
  [60, "1 min apart"],
  [120, "2 min apart"],
  [300, "5 min apart"],
];

/** Rebuild a SlotState around media already sitting in R2 — nothing re-uploads. */
function slotFromUrl(
  url: string,
  kind: AssetKind,
  thumbUrl: string | null | undefined,
  fallbackName: string
): SlotState {
  const name = decodeURIComponent(url.split("?")[0].split("/").pop() || fallbackName)
    // Uploads are keyed "<timestamp>-<original name>"; show the original.
    .replace(/^\d{10,}-/, "");
  return {
    kind,
    fileName: name || fallbackName,
    previewUrl: url,
    uploading: false,
    progress: 100,
    r2Url: url,
    thumbUrl: thumbUrl || null,
    error: null,
  };
}

/**
 * Feed/vertical slot from a draft asset. Edited videos come back as their
 * clean original plus the text/cut spec, so they stay editable and are never
 * edited twice; the existing render is reused until the edit changes.
 */
function slotFromAsset(a: DraftAsset, fallbackName: string): SlotState {
  const text = !!(a.textOverlays?.length && a.frameWidth && a.frameHeight);
  const edit = !!a.videoEdit?.clips?.length;
  if (a.originalFileUrl && (text || edit)) {
    const slot: SlotState = {
      ...slotFromUrl(a.originalFileUrl, a.kind, a.originalThumbnailUrl, fallbackName),
      ...(text
        ? { overlays: a.textOverlays!, frameW: a.frameWidth!, frameH: a.frameHeight! }
        : {}),
      ...(edit ? { edit: a.videoEdit! } : {}),
    };
    return {
      ...slot,
      rendered: { key: renderKey(slot), url: a.fileUrl, thumbUrl: a.thumbnailUrl || null },
    };
  }
  return slotFromUrl(a.fileUrl, a.kind, a.thumbnailUrl, fallbackName);
}

/**
 * Turn a past draft back into an editable, unpublished ad. The creative is
 * reused by URL rather than re-uploaded, so the copy is instant and the new ad
 * points at the same R2 objects as the original.
 */
function adStateFromDraft(draft: AdDraft): AdState {
  const cards = draft.assets
    .filter((a) => a.role === "card")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const post = draft.assets.find((a) => a.sourceInstagramMediaId) || null;
  const feed = draft.assets.find((a) => a.role === "feed") || null;
  const vertical = draft.assets.find((a) => a.role === "vertical") || null;

  return {
    ...newAd(null),
    adName: draft.adName ? `${draft.adName} (copy)` : "",
    adNameAuto: !draft.adName,
    partnership: !!(draft.partnershipSponsorId || draft.partnershipSponsorLabel),
    sponsorId: draft.partnershipSponsorId || "",
    sponsorLabel: draft.partnershipSponsorLabel || "",
    format: cards.length > 0 ? "carousel" : post ? "post" : "single",
    letMetaOrder: !!draft.copy.multiShareOptimized,
    igPost: post
      ? {
          id: post.sourceInstagramMediaId!,
          mediaType: post.kind === "video" ? "VIDEO" : "IMAGE",
          mediaProductType: null,
          mediaUrl: post.fileUrl || null,
          thumbnailUrl: post.thumbnailUrl || null,
          permalink: post.instagramPermalink || null,
          caption: null,
          timestamp: null,
          eligibleToBoost: null,
        }
      : null,
    cards: cards.map((c) => ({
      cardId: nextId(),
      headline: c.cardHeadline || "",
      link: c.cardLink || "",
      slot: slotFromUrl(c.fileUrl, c.kind, c.thumbnailUrl, "card"),
      vertical: c.verticalFileUrl
        ? slotFromUrl(c.verticalFileUrl, c.kind, c.verticalThumbnailUrl, "card-9x16")
        : null,
    })),
    feed: !post && feed ? slotFromAsset(feed, "creative") : null,
    vertical: vertical ? slotFromAsset(vertical, "creative-9x16") : null,
    copy: { ...emptyCopy(null), ...draft.copy },
  };
}

/** Rebuild launcher ads from their saved (autosave / parked batch) form. */
function restoreAds(savedAds: any): AdState[] {
  return (Array.isArray(savedAds) ? savedAds : []).map((a: any) => ({
    ...newAd(null),
    adName: a.adName || "",
    adNameAuto: typeof a.adNameAuto === "boolean" ? a.adNameAuto : !a.adName,
    partnership: !!a.partnership,
    sponsorId: a.sponsorId || "",
    sponsorLabel: a.sponsorLabel || "",
    format:
      a.format === "carousel"
        ? ("carousel" as const)
        : a.format === "post"
          ? ("post" as const)
          : ("single" as const),
    letMetaOrder: !!a.letMetaOrder,
    igPost: a.igPost || null,
    cards: (a.cards || [])
      .filter((c: any) => c?.r2Url)
      .map((c: any) => ({
        cardId: nextId(),
        headline: c.headline || "",
        link: c.link || "",
        slot: {
          kind: c.kind,
          fileName: c.fileName || "card",
          previewUrl: c.r2Url,
          uploading: false,
          progress: 100,
          r2Url: c.r2Url,
          thumbUrl: c.thumbUrl || null,
          error: null,
        },
        vertical: c.vertical?.r2Url
          ? {
              kind: c.vertical.kind,
              fileName: c.vertical.fileName || "card-9x16",
              previewUrl: c.vertical.r2Url,
              uploading: false,
              progress: 100,
              r2Url: c.vertical.r2Url,
              thumbUrl: c.vertical.thumbUrl || null,
              error: null,
            }
          : null,
      })),
    copy: { ...emptyCopy(null), ...(a.copy || {}) },
    feed: a.feed?.r2Url
      ? {
          kind: a.feed.kind,
          fileName: a.feed.fileName || "creative",
          previewUrl: a.feed.r2Url,
          uploading: false,
          progress: 100,
          r2Url: a.feed.r2Url,
          thumbUrl: a.feed.thumbUrl || null,
          error: null,
          ...slotTextFields(a.feed),
        }
      : null,
    vertical: a.vertical?.r2Url
      ? {
          kind: a.vertical.kind,
          fileName: a.vertical.fileName || "creative",
          previewUrl: a.vertical.r2Url,
          uploading: false,
          progress: 100,
          r2Url: a.vertical.r2Url,
          thumbUrl: a.vertical.thumbUrl || null,
          error: null,
          ...slotTextFields(a.vertical),
        }
      : null,
  }));
}

/**
 * The restorable form of a batch. Published/submitted ads are left out — a
 * resurrected "done" ad would arrive as a re-publishable draft.
 */
function serializeAds(ads: AdState[]) {
  return ads.filter((a) => a.phase !== "done").map((a) => ({
    adName: a.adName,
    adNameAuto: a.adNameAuto,
    partnership: a.partnership,
    sponsorId: a.sponsorId,
    sponsorLabel: a.sponsorLabel,
    format: a.format,
    letMetaOrder: a.letMetaOrder,
    igPost: a.igPost,
    cards: a.cards
      .filter((c) => c.slot.r2Url)
      .map((c) => ({
        kind: c.slot.kind,
        fileName: c.slot.fileName,
        r2Url: c.slot.r2Url,
        thumbUrl: c.slot.thumbUrl,
        headline: c.headline,
        link: c.link,
        vertical: c.vertical?.r2Url
          ? {
              kind: c.vertical.kind,
              fileName: c.vertical.fileName,
              r2Url: c.vertical.r2Url,
              thumbUrl: c.vertical.thumbUrl,
            }
          : null,
      })),
    copy: a.copy,
    feed: a.feed?.r2Url
      ? {
          kind: a.feed.kind,
          fileName: a.feed.fileName,
          r2Url: a.feed.r2Url,
          thumbUrl: a.feed.thumbUrl,
          ...slotTextFields(a.feed),
        }
      : null,
    vertical: a.vertical?.r2Url
      ? {
          kind: a.vertical.kind,
          fileName: a.vertical.fileName,
          r2Url: a.vertical.r2Url,
          thumbUrl: a.vertical.thumbUrl,
          ...slotTextFields(a.vertical),
        }
      : null,
  }));
}

/** True once an ad holds anything worth keeping. */
function adHasContent(a: AdState): boolean {
  return !!(
    a.feed ||
    a.vertical ||
    a.cards.length ||
    a.igPost ||
    a.adName.trim() ||
    a.copy.primaryText.trim() ||
    a.copy.headline.trim()
  );
}

function adUploading(a: AdState): boolean {
  return !!(
    a.feed?.uploading ||
    a.vertical?.uploading ||
    a.cards.some((c) => c.slot.uploading || c.vertical?.uploading)
  );
}

export function AdLauncher({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [tab, setTab] = useState<"create" | "review">(
    searchParams?.get("review") ? "review" : "create"
  );

  // Bell notifications navigate to /ads?review=1&draft=<id>; when already on
  // /ads only the query changes, so sync the tab to it after mount too.
  const reviewParam = searchParams?.get("review");
  const focusDraftId = searchParams?.get("draft") || null;
  useEffect(() => {
    if (reviewParam) setTab("review");
  }, [reviewParam, focusDraftId]);
  const [defaults, setDefaults] = useState<LauncherDefaults | null>(null);
  const [targets, setTargets] = useState<TargetsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(true);

  const [campaignId, setCampaignId] = useState("");
  const [adsetId, setAdsetId] = useState("");
  const [ads, setAds] = useState<AdState[]>([]);
  /** Latest ads for async handlers (file drops) that shouldn't re-bind on every change. */
  const adsRef = useRef(ads);
  adsRef.current = ads;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [publishLive, setPublishLive] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [showPaused, setShowPaused] = useState(false);
  // A queue rather than one request: a bulk drop can bring several images
  // that each need cropping; the dialog works through them in order.
  const [cropQueue, setCropQueue] = useState<
    {
      /** Unique per request — keys the dialog so a repeat request for the same file never reuses a finished one */
      id: number;
      localId: string;
      file: File;
      /** Target ratio — 1 or 4/5 for feed, 1 for cards, 9/16 for the stories & reels slot */
      aspect: number;
      /** Slot the cropped file goes back into */
      target: "feed" | "vertical" | "card";
      /**
       * Re-crop of media already in the slot (opened from the slot's Reframe
       * button) rather than the prompt for a new upload.
       */
      reframe?: boolean;
    }[]
  >([]);
  const cropRequest = cropQueue[0] || null;
  const cropRequestSeq = useRef(0);
  const queueCrop = useCallback(
    (entry: Omit<(typeof cropQueue)[number], "id">) =>
      setCropQueue((q) => [...q, { ...entry, id: ++cropRequestSeq.current }]),
    []
  );
  /** Bulk publish: ads per new ad set (0 = everything into the selected ad set). */
  const [splitSize, setSplitSize] = useState(0);
  /** Name stem for the split ad sets; "" = derived from the selected ad set. */
  const [splitBaseName, setSplitBaseName] = useState("");
  /** New ad sets made on publish acquire new customers only unless switched off. */
  const [splitNewCustomers, setSplitNewCustomers] = useState(true);
  // Seconds between ads on publish. A big batch back to back trips Meta's
  // per-account API-call limit (each video is uploaded, polled, then built).
  const [publishGap, setPublishGap] = useState(60);
  const stopPublishRef = useRef(false);
  /** Ad sets already created for a group this session, so a retry reuses them. */
  const groupAdsetsRef = useRef<Map<string, AdsetSummary>>(new Map());
  const [textEdit, setTextEdit] = useState<{ localId: string; role: "feed" | "vertical" } | null>(
    null
  );
  const [showNewAdset, setShowNewAdset] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  /** Ad name a recreated copy came from, for the one-off banner on the Create tab. */
  const [recreatedFrom, setRecreatedFrom] = useState<string | null>(null);
  const restoredRef = useRef(false);
  /** The batch being worked on, and the ones set aside for later. */
  const [batchName, setBatchName] = useState("");
  const [parked, setParked] = useState<ParkedBatch[]>([]);
  const templateLib = useTemplateLibrary();

  const selected = ads.find((a) => a.localId === selectedId) || null;

  /**
   * Every distinct product selection in the batch and the ads that carry it,
   * so another hook or clip of the same outfit can be tagged with one click
   * ("Same as …") instead of searching the catalogue again.
   */
  const productSets = useMemo(() => {
    const sets = new Map<string, { products: AdProductRef[]; ads: AdState[] }>();
    for (const a of ads) {
      const products = a.copy.products || [];
      if (!products.length) continue;
      const key = productSetKey(products);
      const entry = sets.get(key);
      if (entry) entry.ads.push(a);
      else sets.set(key, { products, ads: [a] });
    }
    return sets;
  }, [ads]);
  const campaign = targets?.campaigns.find((c) => c.id === campaignId) || null;
  const adset = campaign?.adsets.find((a) => a.id === adsetId) || null;

  // Hide paused campaigns/ad sets unless asked — but never hide the current selection.
  const visibleCampaigns = (targets?.campaigns || []).filter(
    (c) => showPaused || c.effective_status === "ACTIVE" || c.id === campaignId
  );
  const visibleAdsets = (campaign?.adsets || []).filter(
    (a) => showPaused || a.effective_status === "ACTIVE" || a.id === adsetId
  );

  /**
   * "Recreate as new ad" from the review tab: clone a past draft into the
   * builder, aim it at the same campaign/ad set when those still exist, and
   * switch tabs so it's ready to edit.
   */
  const recreateDraft = useCallback(
    (draft: AdDraft) => {
      const ad = adStateFromDraft(draft);
      setAds((prev) => [...prev, ad]);
      setSelectedId(ad.localId);
      // Only preselect a destination we can actually show in the selects —
      // a deleted or archived campaign would leave the control blank but
      // non-empty underneath, and publish against a stale id.
      const campaign = targets?.campaigns.find((c) => c.id === draft.campaignId);
      if (campaign) {
        setCampaignId(campaign.id);
        setAdsetId(campaign.adsets.some((a) => a.id === draft.adsetId) ? draft.adsetId : "");
      }
      setRecreatedFrom(draft.adName);
      setTab("create");
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [targets]
  );

  const fetchTargets = useCallback(async (keep?: { campaignId: string; adset: AdsetSummary }) => {
    setLoadingTargets(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/ads/targets");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load campaigns");
      // Meta lags a few seconds before a just-created ad set shows up as
      // ACTIVE/PAUSED in the campaigns listing — keep it rather than drop it.
      if (keep) {
        data.campaigns = (data as TargetsResponse).campaigns.map((c) =>
          c.id === keep.campaignId && !c.adsets.some((a) => a.id === keep.adset.id)
            ? { ...c, adsets: [keep.adset, ...c.adsets] }
            : c
        );
      }
      setTargets(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load campaigns");
    } finally {
      setLoadingTargets(false);
    }
  }, []);

  useEffect(() => {
    fetchTargets();
    fetch("/api/ads/defaults")
      .then((r) => r.json())
      .then((d) => {
        if (!d.error) setDefaults(d);
      })
      .catch(() => {});
    if (isAdmin) {
      fetch("/api/ads/drafts")
        .then((r) => r.json())
        .then((d) => setPendingCount(d.queue?.length || 0))
        .catch(() => {});
    }
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      if (raw) setPresets(JSON.parse(raw));
    } catch {}
  }, [fetchTargets, isAdmin]);

  // Restore the autosaved draft once.
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    try {
      const rawParked = localStorage.getItem(PARKED_KEY);
      const list = rawParked ? JSON.parse(rawParked) : [];
      if (Array.isArray(list)) setParked(list.filter((b) => b?.id && Array.isArray(b.ads)));
    } catch {}
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) {
        setAds([newAd(null)]);
        return;
      }
      const saved = JSON.parse(raw);
      setCampaignId(saved.campaignId || "");
      setAdsetId(saved.adsetId || "");
      setBatchName(typeof saved.name === "string" ? saved.name : "");
      const restored = restoreAds(saved.ads);
      setAds(restored.length ? restored : [newAd(null)]);
    } catch {
      setAds([newAd(null)]);
    }
  }, []);

  useEffect(() => {
    if (!selectedId && ads.length) setSelectedId(ads[0].localId);
  }, [ads, selectedId]);

  // Keep auto-named ads in sync with their partner, media and file. Only
  // unpublished ads: a name Meta already has stays as it is.
  useEffect(() => {
    setAds((prev) => {
      let changed = false;
      const next = prev.map((a) => {
        if (!a.adNameAuto || (a.phase !== "idle" && a.phase !== "error")) return a;
        const name = autoAdName(a);
        if (name === a.adName) return a;
        changed = true;
        return { ...a, adName: name };
      });
      return changed ? next : prev;
    });
  }, [ads]);

  // Autosave everything restorable.
  useEffect(() => {
    if (!restoredRef.current) return;
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          campaignId,
          adsetId,
          name: batchName,
          ads: serializeAds(ads),
        })
      );
    } catch {}
  }, [ads, campaignId, adsetId, batchName]);

  const updateAd = useCallback((localId: string, patch: Partial<AdState>) => {
    setAds((prev) => prev.map((a) => (a.localId === localId ? { ...a, ...patch } : a)));
  }, []);

  const updateCopy = useCallback(
    (localId: string, patch: Partial<AdCopy>) => {
      setAds((prev) =>
        prev.map((a) => (a.localId === localId ? { ...a, copy: { ...a.copy, ...patch } } : a))
      );
    },
    []
  );

  const beginUpload = useCallback(
    async (localId: string, role: AssetRole, kind: AssetKind, file: File) => {
      const previewUrl = URL.createObjectURL(file);
      const slot: SlotState = {
        kind,
        fileName: file.name,
        previewUrl,
        uploading: true,
        progress: 0,
        r2Url: null,
        thumbUrl: null,
        error: null,
      };
      updateAd(localId, { [role === "feed" ? "feed" : "vertical"]: slot } as Partial<AdState>);

      const setSlot = (patch: Partial<SlotState>) => {
        setAds((prev) =>
          prev.map((a) => {
            if (a.localId !== localId) return a;
            const current = role === "feed" ? a.feed : a.vertical;
            if (!current) return a;
            return { ...a, [role === "feed" ? "feed" : "vertical"]: { ...current, ...patch } };
          })
        );
      };

      try {
        const key = `meta-ads/${Date.now()}-${sanitizeFileName(file.name)}`;
        const { url } = await uploadToR2({
          key,
          contentType: file.type,
          body: file,
          onProgress: (p) => setSlot({ progress: p }),
        });

        let thumbUrl: string | null = null;
        if (kind === "video") {
          const thumb = await makeVideoThumb(file);
          if (thumb) {
            const thumbRes = await uploadToR2({
              key: `${key}-thumb.jpg`,
              contentType: "image/jpeg",
              body: thumb,
            });
            thumbUrl = thumbRes.url;
          }
        }
        setSlot({ uploading: false, progress: 100, r2Url: url, thumbUrl });
      } catch (err) {
        setSlot({
          uploading: false,
          error: err instanceof Error ? err.message : "Upload failed",
        });
      }
    },
    [updateAd]
  );

  /**
   * Save the editor's result for one slot. The first time text or cuts are
   * added, the other slot's video gets a copy so 1:1 and 9:16 start in sync:
   * text always (same relative position and timing), cuts only when the other
   * video is the same length (i.e. the same footage). After that each slot is
   * edited independently.
   */
  const saveEdit = useCallback(
    async (localId: string, role: "feed" | "vertical", result: VideoEditorResult) => {
      const { overlays, edit, frame, sourceDuration } = result;
      const otherRole = role === "feed" ? "vertical" : "feed";
      const ad = ads.find((a) => a.localId === localId);
      const other = ad?.[otherRole];
      const otherMeta =
        other?.kind === "video" && (overlays.length || edit)
          ? await videoSize(other.previewUrl)
          : null;
      const copyText = !!(otherMeta && overlays.length && !other?.overlays?.length);
      const copyCut = !!(
        otherMeta &&
        edit &&
        !other?.edit &&
        Math.abs(otherMeta.duration - sourceDuration) <= 0.1
      );
      setAds((prev) =>
        prev.map((a) => {
          if (a.localId !== localId) return a;
          const slot = a[role];
          if (!slot) return a;
          const next: AdState = {
            ...a,
            [role]: {
              ...slot,
              ...(overlays.length
                ? { overlays, frameW: frame.w, frameH: frame.h }
                : { overlays: undefined, frameW: undefined, frameH: undefined }),
              edit: edit ?? undefined,
            },
          };
          const o = a[otherRole];
          if (otherMeta && o && o.kind === "video" && (copyText || copyCut)) {
            next[otherRole] = {
              ...o,
              ...(copyText
                ? {
                    overlays: overlays.map((x) => ({ ...x, id: newOverlayId() })),
                    frameW: otherMeta.w,
                    frameH: otherMeta.h,
                  }
                : {}),
              ...(copyCut && edit
                ? { edit: { ...edit, clips: edit.clips.map((c) => ({ ...c, id: newClipId() })) } }
                : {}),
            };
          }
          return next;
        })
      );
    },
    [ads]
  );

  /**
   * Render a slot's edit (text and/or cuts) into a new video, reusing the last
   * render when nothing changed, and return the rendered file's URLs.
   */
  const burnIn = useCallback(
    async (
      localId: string,
      role: "feed" | "vertical",
      slot: SlotState,
      onProgress: (p: number) => void
    ): Promise<{ url: string; thumbUrl: string | null }> => {
      const key = renderKey(slot);
      if (slot.rendered?.key === key) return slot.rendered;

      let source: Blob;
      try {
        source = await (await fetch(slot.previewUrl)).blob();
      } catch {
        source = await (await fetch(slot.r2Url!)).blob();
      }
      const rendered = await renderEditedVideo(
        source,
        hasText(slot) ? slot.overlays! : [],
        slot.edit,
        onProgress
      );

      const base = `meta-ads/${Date.now()}-${sanitizeFileName(
        slot.fileName.replace(/\.[^.]+$/, "")
      )}-edited.mp4`;
      const { url } = await uploadToR2({ key: base, contentType: "video/mp4", body: rendered });
      let thumbUrl: string | null = null;
      const thumb = await makeVideoThumb(new File([rendered], "render.mp4", { type: "video/mp4" }));
      if (thumb) {
        thumbUrl = (
          await uploadToR2({ key: `${base}-thumb.jpg`, contentType: "image/jpeg", body: thumb })
        ).url;
      }
      const result = { key, url, thumbUrl };
      setAds((prev) =>
        prev.map((a) => {
          const s = a.localId === localId ? a[role] : null;
          return s && renderKey(s) === key ? { ...a, [role]: { ...s, rendered: result } } : a;
        })
      );
      return result;
    },
    []
  );

  const handleFile = useCallback(
    async (localId: string, role: AssetRole, file: File) => {
      const kind: AssetKind | null = file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("video/")
          ? "video"
          : null;
      if (!kind) return;

      // Images that don't already match the slot's ratio go through the
      // interactive crop first — 1:1 or 4:5 for feed, 9:16 for stories & reels.
      // Videos too, for the feed slot only: that's where a story-shaped clip
      // needs reframing, and the dialog offers to keep it uncropped.
      if (
        (kind === "image" && (role === "feed" || role === "vertical")) ||
        (kind === "video" && role === "feed" && canBurnInText())
      ) {
        if (role === "feed") {
          // A file that is already square or portrait is taken as-is and the
          // slot follows its ratio; anything else is cropped to the slot's
          // current choice (switchable in the dialog).
          const found = await detectAspect(file, FEED_ASPECTS);
          if (found === null) {
            const ad = adsRef.current.find((a) => a.localId === localId);
            const aspect = ad?.feedAspect ?? FEED_ASPECT;
            queueCrop({ localId, file, aspect, target: role });
            return;
          }
          updateAd(localId, { feedAspect: found });
        } else if (!(await matchesAspect(file, VERTICAL_ASPECT))) {
          queueCrop({ localId, file, aspect: VERTICAL_ASPECT, target: role });
          return;
        }
      }

      beginUpload(localId, role, kind, file);
    },
    [beginUpload, updateAd]
  );

  /**
   * Reopen the crop dialog on media already in a slot — e.g. zoom a 9:16
   * clip in to cut off the top. Uploads never prompt for this on the
   * stories & reels slot, so it is always the user's call. The cropped file
   * replaces the slot; cuts carry over (they are time-based) but burnt-in
   * text does not, so the button is disabled while text is present.
   */
  const reframeSlotInner = useCallback(
    async (localId: string, role: "feed" | "vertical", feedAspect: number, slot: SlotState) => {
      let blob: Blob | null = null;
      try {
        blob = await (await fetch(slot.previewUrl)).blob();
      } catch {
        try {
          if (slot.r2Url) blob = await (await fetch(slot.r2Url)).blob();
        } catch {
          blob = null;
        }
      }
      if (!blob) {
        updateAd(localId, {
          [role]: { ...slot, error: "Couldn't reload this file to reframe it" },
        } as Partial<AdState>);
        return;
      }
      const type = blob.type || (slot.kind === "video" ? "video/mp4" : "image/jpeg");
      const file = new File([blob], slot.fileName, { type });
      const aspect = role === "feed" ? feedAspect : VERTICAL_ASPECT;
      // Never stack a second crop on a slot that already has one waiting.
      setCropQueue((q) =>
        q.some((e) => e.localId === localId && e.target === role)
          ? q
          : [...q, { localId, file, aspect, target: role, reframe: true, id: ++cropRequestSeq.current }]
      );
    },
    [updateAd]
  );
  const reframeInFlight = useRef(new Set<string>());
  const reframeSlot = useCallback(
    async (localId: string, role: "feed" | "vertical") => {
      const ad = adsRef.current.find((a) => a.localId === localId);
      const slot = ad?.[role];
      if (!ad || !slot || slot.uploading) return;
      // Reading a large clip back takes a moment, long enough for a second
      // click — which must not queue a second crop of the same file.
      const inFlightKey = `${localId}:${role}`;
      if (reframeInFlight.current.has(inFlightKey)) return;
      reframeInFlight.current.add(inFlightKey);
      try {
        await reframeSlotInner(localId, role, ad.feedAspect, slot);
      } finally {
        reframeInFlight.current.delete(inFlightKey);
      }
    },
    [reframeSlotInner]
  );

  /**
   * Bulk drop: one single-format ad per file (auto-named from it). Copy,
   * link and partnership come from the ad being edited, so set those once
   * and drop the folder. Untouched blank ads are replaced rather than kept.
   */
  const bulkAdd = useCallback(
    async (files: File[]) => {
      const media = files.filter(
        (f) => f.type.startsWith("video/") || f.type.startsWith("image/")
      );
      if (!media.length) return;
      const template = selected;
      const created = media.map((file) => ({
        file,
        ad: {
          ...newAd(defaults),
          partnership: template?.partnership || false,
          sponsorId: template?.sponsorId || "",
          sponsorLabel: template?.sponsorLabel || "",
          copy: template ? { ...template.copy } : emptyCopy(defaults),
        } as AdState,
      }));
      const isBlank = (a: AdState) =>
        a.phase === "idle" &&
        !a.adName.trim() &&
        !a.feed &&
        !a.vertical &&
        !a.cards.length &&
        !a.igPost;
      setAds((prev) => [...prev.filter((a) => !isBlank(a)), ...created.map((c) => c.ad)]);
      setSelectedId(created[0].ad.localId);

      // Three uploads at a time — a folder of 4K clips all at once stalls the tab.
      const queue = [...created];
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { file, ad } = next;
          const kind: AssetKind = file.type.startsWith("video/") ? "video" : "image";
          if (kind === "image") {
            const found = await detectAspect(file, FEED_ASPECTS);
            if (found === null) {
              queueCrop({ localId: ad.localId, file, aspect: ad.feedAspect, target: "feed" });
              continue;
            }
            if (found !== ad.feedAspect) updateAd(ad.localId, { feedAspect: found });
          }
          await beginUpload(ad.localId, "feed", kind, file);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    },
    [beginUpload, defaults, selected, updateAd]
  );

  const addCardUpload = useCallback(async (localId: string, kind: AssetKind, file: File) => {
    const cardId = nextId();
    const previewUrl = URL.createObjectURL(file);
    setAds((prev) =>
      prev.map((a) =>
        a.localId === localId && a.cards.length < 10
          ? {
              ...a,
              cards: [
                ...a.cards,
                {
                  cardId,
                  headline: "",
                  link: "",
                  vertical: null,
                  slot: {
                    kind,
                    fileName: file.name,
                    previewUrl,
                    uploading: true,
                    progress: 0,
                    r2Url: null,
                    thumbUrl: null,
                    error: null,
                  },
                },
              ],
            }
          : a
      )
    );

    const setCardSlot = (patch: Partial<SlotState>) =>
      setAds((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                cards: a.cards.map((c) =>
                  c.cardId === cardId ? { ...c, slot: { ...c.slot, ...patch } } : c
                ),
              }
            : a
        )
      );

    try {
      const asset = await uploadAdAsset(file, "card", kind, (p) => setCardSlot({ progress: p }));
      setCardSlot({
        uploading: false,
        progress: 100,
        r2Url: asset.fileUrl,
        thumbUrl: asset.thumbnailUrl || null,
      });
    } catch (err) {
      setCardSlot({
        uploading: false,
        error: err instanceof Error ? err.message : "Upload failed",
      });
    }
  }, []);

  const handleCardFile = useCallback(
    async (localId: string, file: File) => {
      const kind: AssetKind | null = file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("video/")
          ? "video"
          : null;
      if (!kind) return;
      // Carousel cards must be square on Instagram — crop non-square images.
      if (kind === "image" && !(await matchesAspect(file, FEED_ASPECT))) {
        queueCrop({ localId, file, aspect: FEED_ASPECT, target: "card" });
        return;
      }
      addCardUpload(localId, kind, file);
    },
    [addCardUpload]
  );

  const handleCardVerticalFile = useCallback(async (localId: string, cardId: string, file: File) => {
    const kind: AssetKind | null = file.type.startsWith("image/")
      ? "image"
      : file.type.startsWith("video/")
        ? "video"
        : null;
    if (!kind) return;
    const previewUrl = URL.createObjectURL(file);
    const setVertical = (vertical: SlotState | null | ((v: SlotState) => SlotState)) =>
      setAds((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                cards: a.cards.map((c) =>
                  c.cardId === cardId
                    ? {
                        ...c,
                        vertical:
                          typeof vertical === "function"
                            ? c.vertical
                              ? vertical(c.vertical)
                              : c.vertical
                            : vertical,
                      }
                    : c
                ),
              }
            : a
        )
      );

    setVertical({
      kind,
      fileName: file.name,
      previewUrl,
      uploading: true,
      progress: 0,
      r2Url: null,
      thumbUrl: null,
      error: null,
    });
    try {
      const asset = await uploadAdAsset(file, "card", kind, (p) =>
        setVertical((v) => ({ ...v, progress: p }))
      );
      setVertical((v) => ({
        ...v,
        uploading: false,
        progress: 100,
        r2Url: asset.fileUrl,
        thumbUrl: asset.thumbnailUrl || null,
      }));
    } catch (err) {
      setVertical((v) => ({
        ...v,
        uploading: false,
        error: err instanceof Error ? err.message : "Upload failed",
      }));
    }
  }, []);

  const clearCardVertical = useCallback((localId: string, cardId: string) => {
    setAds((prev) =>
      prev.map((a) =>
        a.localId === localId
          ? {
              ...a,
              cards: a.cards.map((c) => (c.cardId === cardId ? { ...c, vertical: null } : c)),
            }
          : a
      )
    );
  }, []);

  const moveCard = useCallback((localId: string, cardId: string, dir: -1 | 1) => {
    setAds((prev) =>
      prev.map((a) => {
        if (a.localId !== localId) return a;
        const idx = a.cards.findIndex((c) => c.cardId === cardId);
        const to = idx + dir;
        if (idx < 0 || to < 0 || to >= a.cards.length) return a;
        const cards = [...a.cards];
        [cards[idx], cards[to]] = [cards[to], cards[idx]];
        return { ...a, cards };
      })
    );
  }, []);

  const removeCard = useCallback((localId: string, cardId: string) => {
    setAds((prev) =>
      prev.map((a) =>
        a.localId === localId ? { ...a, cards: a.cards.filter((c) => c.cardId !== cardId) } : a
      )
    );
  }, []);

  const updateCard = useCallback(
    (localId: string, cardId: string, patch: Partial<Pick<CardState, "headline" | "link">>) => {
      setAds((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                cards: a.cards.map((c) => (c.cardId === cardId ? { ...c, ...patch } : c)),
              }
            : a
        )
      );
    },
    []
  );

  const validateAd = useCallback(
    (ad: AdState): string | null => {
      if (!ad.adName.trim()) return "Name the ad";
      // Existing posts carry their own media and caption — only the button
      // destination is authored here.
      if (ad.format === "post") {
        if (!ad.igPost) return "Pick an Instagram post";
        if (!ad.copy.link.trim()) return "Add the website URL";
        return null;
      }
      if (ad.format === "carousel") {
        if (ad.cards.length < 2) return "Add at least 2 carousel cards";
        if (ad.cards.length > 10) return "A carousel can have at most 10 cards";
        if (ad.cards.some((c) => c.slot.uploading || c.vertical?.uploading)) return "Still uploading";
        if (ad.cards.some((c) => !c.slot.r2Url)) return "A card failed to upload — remove it and retry";
        if (ad.cards.some((c) => c.vertical && !c.vertical.r2Url))
          return "A 9:16 upload failed — remove it and retry";
        const withVertical = ad.cards.filter((c) => c.vertical?.r2Url).length;
        if (withVertical > 0 && withVertical < ad.cards.length) {
          return "Every card needs a 9:16 version (or remove them all)";
        }
        if (withVertical > 0) {
          if (new Set(ad.cards.map((c) => c.slot.kind)).size > 1) {
            return "Per-placement carousels need every card to be the same media type";
          }
          if (ad.cards.some((c) => c.vertical && c.vertical.kind !== c.slot.kind)) {
            return "Each 9:16 must be the same media type as its card";
          }
        }
      } else {
        if (!ad.feed?.r2Url) return "Upload a feed creative";
        if (ad.feed.uploading || ad.vertical?.uploading) return "Still uploading";
        if (ad.vertical && ad.vertical.kind !== ad.feed.kind) {
          return "Feed and 9:16 must both be images or both videos";
        }
      }
      if (ad.partnership && !ad.sponsorId.trim()) return "Pick or enter the partner's IG ID";
      if (!ad.copy.primaryText.trim()) return "Write the primary text";
      if (!ad.copy.headline.trim()) return "Add a headline";
      if (!ad.copy.link.trim()) return "Add the website URL";
      return null;
    },
    []
  );

  // Split publishing: consecutive runs of `splitSize` ads in batch order each
  // get a new ad set, cloned from the selected one and numbered on from the
  // campaign's existing "<stem> N" ad sets (pinstripe 9 → pinstripe 10, 11…).
  const splitting = isAdmin && splitSize > 0;
  const splitStem = (splitBaseName.trim() || (adset?.name || "").replace(/\s*\d+\s*$/, "")).trim();
  const splitFirstNumber = useMemo(() => {
    if (!campaign || !splitStem) return 1;
    const re = new RegExp(`^${splitStem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(\\d+)$`);
    let max = 0;
    for (const a of campaign.adsets) {
      const name = a.name.trim();
      if (name === splitStem) max = Math.max(max, 1);
      const m = name.match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max + 1;
  }, [campaign, splitStem]);
  const splitSizes = useMemo(
    () => splitPlan(ads.length, splitting ? splitSize : 0),
    [ads.length, splitSize, splitting]
  );
  const splitGroupCount = splitting ? splitSizes.length : 0;
  const splitGroupOf = (localId: string) =>
    groupOfIndex(splitSizes, ads.findIndex((a) => a.localId === localId));
  /** The ad set an ad went into, or will go into on publish. */
  const splitTargetName = (localId: string) => {
    const group = splitGroupOf(localId);
    const made = groupAdsetsRef.current.get(`${adset?.id}|${splitStem}|${splitSize}|${group}`);
    if (made) return made.name;
    const createdGroups = new Set(
      Array.from(groupAdsetsRef.current.keys())
        .filter((k) => k.startsWith(`${adset?.id}|${splitStem}|${splitSize}|`))
        .map((k) => Number(k.split("|").pop()))
    );
    let pending = 0;
    for (let g = 0; g < group; g++) if (!createdGroups.has(g)) pending++;
    return `${splitStem} ${splitFirstNumber + pending}`;
  };

  const publishAll = useCallback(async () => {
    if (!campaign || !adset || !defaults?.pageId || publishing) return;
    if (splitting && !splitStem) return;
    setPublishing(true);
    stopPublishRef.current = false;
    for (const a of ads) {
      if (a.phase !== "done" && !validateAd(a)) {
        updateAd(a.localId, { phase: "queued", phaseMsg: "Queued" });
      }
    }

    let template: AdsetTemplate | null = null;
    let nextNumber = splitFirstNumber;
    const adsetFor = async (ad: AdState): Promise<AdsetSummary> => {
      if (!splitting) return adset;
      const group = groupOfIndex(splitSizes, ads.findIndex((a) => a.localId === ad.localId));
      const key = `${adset.id}|${splitStem}|${splitSize}|${group}`;
      const existing = groupAdsetsRef.current.get(key);
      if (existing) return existing;

      const name = `${splitStem} ${nextNumber}`;
      updateAd(ad.localId, { phase: "working", phaseMsg: `Creating ad set ${name}…` });
      if (!template) {
        const qs = new URLSearchParams({ campaignId: campaign.id, sourceAdsetId: adset.id });
        const tRes = await fetch(`/api/ads/adsets?${qs}`);
        const tData = await tRes.json();
        if (!tRes.ok) throw new Error(tData.error || "Could not read the ad set to copy");
        template = tData as AdsetTemplate;
      }
      const res = await fetch("/api/ads/adsets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: campaign.id,
          sourceAdsetId: adset.id,
          name,
          countries: template.countries,
          bidAmount: template.requiresBidAmount ? template.bidAmount : null,
          dailyBudget: template.campaignBudgetOptimization ? null : template.dailyBudget,
          newCustomersOnly: splitNewCustomers,
          status: publishLive ? "ACTIVE" : "PAUSED",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Could not create ad set ${name}`);
      const created = data.adset as AdsetSummary;
      nextNumber++;
      groupAdsetsRef.current.set(key, created);
      // Same as the New ad set dialog: list it now, Meta's listing lags.
      setTargets((prev) =>
        prev
          ? {
              ...prev,
              campaigns: prev.campaigns.map((c) =>
                c.id === campaign.id ? { ...c, adsets: [created, ...c.adsets] } : c
              ),
            }
          : prev
      );
      return created;
    };

    let started = 0;
    for (const ad of ads) {
      if (ad.phase === "done") continue;
      if (stopPublishRef.current) {
        updateAd(ad.localId, { phase: "idle", phaseMsg: "" });
        continue;
      }
      const invalid = validateAd(ad);
      if (invalid) {
        updateAd(ad.localId, { phase: "error", phaseMsg: invalid });
        continue;
      }

      // Pace the batch: count down on this ad's row before it goes out.
      if (publishGap > 0 && started > 0) {
        const until = Date.now() + publishGap * 1000;
        while (Date.now() < until && !stopPublishRef.current) {
          const left = Math.ceil((until - Date.now()) / 1000);
          updateAd(ad.localId, {
            phase: "queued",
            phaseMsg: `Next in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`,
          });
          await new Promise((r) => setTimeout(r, 1000));
        }
        if (stopPublishRef.current) {
          updateAd(ad.localId, { phase: "idle", phaseMsg: "" });
          continue;
        }
      }
      started++;

      let target: AdsetSummary;
      try {
        target = await adsetFor(ad);
      } catch (err) {
        updateAd(ad.localId, {
          phase: "error",
          phaseMsg: err instanceof Error ? err.message : "Could not create the ad set",
        });
        continue;
      }

      updateAd(ad.localId, { phase: "working", phaseMsg: "Saving draft…" });
      let assets: DraftAsset[];
      if (ad.format === "post") {
        const post = ad.igPost!;
        assets = [
          {
            role: "feed",
            kind: post.mediaType === "VIDEO" ? "video" : "image",
            // IG CDN URLs expire, but they only feed the preview — Meta pulls
            // the real media from source_instagram_media_id.
            fileUrl: post.mediaUrl || post.thumbnailUrl || "",
            thumbnailUrl: post.thumbnailUrl,
            sourceInstagramMediaId: post.id,
            instagramPermalink: post.permalink,
          },
        ];
      } else if (ad.format === "carousel") {
        assets = ad.cards.map((c, i) => ({
          role: "card" as const,
          kind: c.slot.kind,
          fileUrl: c.slot.r2Url!,
          thumbnailUrl: c.slot.thumbUrl,
          order: i,
          cardHeadline: c.headline.trim() || null,
          cardLink: c.link.trim() || null,
          verticalFileUrl: c.vertical?.r2Url || null,
          verticalThumbnailUrl: c.vertical?.thumbUrl || null,
        }));
      } else {
        assets = [];
      }

      try {
        if (ad.format === "single") {
          for (const role of ["feed", "vertical"] as const) {
            const slot = ad[role];
            if (!slot?.r2Url) continue;
            const asset: DraftAsset = {
              role,
              kind: slot.kind,
              fileUrl: slot.r2Url,
              thumbnailUrl: slot.thumbUrl,
            };
            if (needsRender(slot)) {
              const label = role === "feed" ? ratioLabel(ad.feedAspect) : "9:16";
              updateAd(ad.localId, { phaseMsg: `Rendering ${label} video…` });
              const out = await burnIn(ad.localId, role, slot, (p) =>
                updateAd(ad.localId, {
                  phaseMsg: `Rendering ${label} video… ${Math.round(p * 100)}%`,
                })
              );
              Object.assign(asset, {
                fileUrl: out.url,
                thumbnailUrl: out.thumbUrl || slot.thumbUrl,
                originalFileUrl: slot.r2Url,
                originalThumbnailUrl: slot.thumbUrl,
                textOverlays: hasText(slot) ? slot.overlays : null,
                frameWidth: hasText(slot) ? slot.frameW : null,
                frameHeight: hasText(slot) ? slot.frameH : null,
                videoEdit: slot.edit ?? null,
              });
            }
            assets.push(asset);
          }
          updateAd(ad.localId, { phaseMsg: "Saving draft…" });
        }

        const submitRes = await fetch("/api/ads/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            adName: ad.adName,
            campaignId: campaign.id,
            campaignName: campaign.name,
            adsetId: target.id,
            adsetName: target.name,
            pageId: defaults.pageId,
            instagramUserId: defaults.instagramUserId,
            // Partnership ads can't reference an organic post — Meta builds
            // the branded-content link from a creative it owns.
            partnershipSponsorId:
              ad.partnership && ad.format !== "post" ? ad.sponsorId.trim() : null,
            partnershipSponsorLabel:
              ad.partnership && ad.format !== "post" ? ad.sponsorLabel.trim() || null : null,
            assets,
            copy:
              ad.format === "carousel"
                ? { ...ad.copy, multiShareOptimized: ad.letMetaOrder }
                : ad.copy,
          }),
        });
        const submitData = await submitRes.json();
        if (!submitRes.ok) throw new Error(submitData.error || "Could not save the draft");

        if (!isAdmin) {
          updateAd(ad.localId, { phase: "done", phaseMsg: "Submitted for approval" });
          continue;
        }

        updateAd(ad.localId, { phase: "working", phaseMsg: "Publishing to Meta…" });
        const pubRes = await fetch("/api/ads/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            draftId: submitData.draftId,
            status: publishLive ? "ACTIVE" : "PAUSED",
          }),
        });
        const pubData = await pubRes.json();
        if (!pubRes.ok) throw new Error(pubData.error || "Publishing failed");

        // The Meta push continues server-side; poll until the draft resolves.
        let resolved: AdDraft | null = null;
        const deadline = Date.now() + 180_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2500));
          const pollRes = await fetch("/api/ads/drafts");
          const pollData = await pollRes.json();
          const d = (pollData.mine || []).find((x: AdDraft) => x.id === pubData.draftId);
          if (d && d.status !== "publishing") {
            resolved = d;
            break;
          }
        }
        if (!resolved) {
          throw new Error("Still publishing — check the Review tab in a minute");
        }
        if (resolved.status === "failed" || resolved.publishError) {
          throw new Error(resolved.publishError || "Publishing failed");
        }
        updateAd(ad.localId, {
          phase: "done",
          phaseMsg: publishLive ? "Live on Meta" : "Created (paused)",
          metaAdId: resolved.metaAdId,
        });
      } catch (err) {
        updateAd(ad.localId, {
          phase: "error",
          phaseMsg: err instanceof Error ? err.message : "Failed",
        });
      }
    }

    setPublishing(false);
  }, [ads, adset, burnIn, campaign, defaults, isAdmin, publishGap, publishLive, publishing, splitFirstNumber, splitNewCustomers, splitSizes, splitStem, splitting, splitSize, updateAd, validateAd]);

  const savePreset = useCallback(() => {
    if (!selected) return;
    const name = window.prompt("Preset name");
    if (!name?.trim()) return;
    const next = [
      ...presets.filter((p) => p.name !== name.trim()),
      { name: name.trim(), copy: selected.copy },
    ];
    setPresets(next);
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
    } catch {}
  }, [presets, selected]);

  const deletePreset = useCallback(
    (name: string) => {
      const next = presets.filter((p) => p.name !== name);
      setPresets(next);
      try {
        localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
      } catch {}
    },
    [presets]
  );

  /**
   * Snapshot the batch for a creator-approval link. Edited videos are rendered
   * first (and cached on the slot, so publishing later reuses the render) —
   * the creator sees exactly what would ship.
   */
  const buildShareItems = useCallback(
    async (onStatus: (msg: string) => void): Promise<ShareItemInput[]> => {
      const items: ShareItemInput[] = [];
      const list = adsRef.current.filter(isShareable);
      for (const [i, ad] of list.entries()) {
        const assets: ShareAsset[] = [];
        if (ad.format === "post") {
          const post = ad.igPost!;
          assets.push({
            role: "feed",
            kind: post.mediaType === "VIDEO" ? "video" : "image",
            fileUrl: post.mediaUrl || post.thumbnailUrl || "",
            thumbnailUrl: post.thumbnailUrl || null,
          });
        } else if (ad.format === "carousel") {
          ad.cards.forEach((c, order) => {
            if (!c.slot.r2Url) return;
            assets.push({
              role: "card",
              kind: c.slot.kind,
              fileUrl: c.slot.r2Url,
              thumbnailUrl: c.slot.thumbUrl,
              order,
              cardHeadline: c.headline.trim() || null,
              verticalFileUrl: c.vertical?.r2Url || null,
              verticalThumbnailUrl: c.vertical?.thumbUrl || null,
            });
          });
        } else {
          for (const role of ["feed", "vertical"] as const) {
            const slot = ad[role];
            if (!slot?.r2Url) continue;
            let fileUrl = slot.r2Url;
            let thumbnailUrl = slot.thumbUrl;
            if (needsRender(slot)) {
              const label = `Rendering video ${i + 1} of ${list.length}…`;
              onStatus(label);
              const out = await burnIn(ad.localId, role, slot, (p) =>
                onStatus(`${label} ${Math.round(p * 100)}%`)
              );
              fileUrl = out.url;
              thumbnailUrl = out.thumbUrl || slot.thumbUrl;
            }
            assets.push({ role, kind: slot.kind, fileUrl, thumbnailUrl });
          }
        }
        const whitelisted = ad.partnership && ad.format !== "post";
        items.push({
          mediaKey: adMediaKey(ad)!,
          adName: ad.adName,
          partnership: whitelisted,
          sponsorLabel: whitelisted ? ad.sponsorLabel.trim() || null : null,
          format: ad.format,
          assets,
          copy: {
            primaryText: ad.copy.primaryText,
            headline: ad.copy.headline,
            description: ad.copy.description,
            cta: ad.copy.cta,
          },
        });
      }
      return items;
    },
    [burnIn]
  );

  /**
   * The unpublished batch ads that shared items refer to. Matched on media;
   * when several ads reuse the same media, the ad name has to match too, so a
   * reply never removes the wrong variant.
   */
  const adsForShareItems = useCallback(
    (items: ShareItem[]): Set<string> => {
      const found = new Set<string>();
      for (const item of items) {
        const sameMedia = ads.filter(
          (a) => a.phase !== "done" && adMediaKey(a) === item.mediaKey
        );
        const hits =
          sameMedia.length > 1 ? sameMedia.filter((a) => a.adName === item.adName) : sameMedia;
        hits.forEach((a) => found.add(a.localId));
      }
      return found;
    },
    [ads]
  );

  const shareableCount = ads.filter(isShareable).length;
  const shareDefaultTitle =
    ads.find((a) => a.partnership && a.sponsorLabel.trim())?.sponsorLabel.trim() || "";

  // Batches: set the current one aside and start (or reopen) another, so a
  // batch waiting on a creator's reply doesn't hold up the launcher.
  const batchHasWork = ads.some((a) => a.phase !== "done" && adHasContent(a));
  const batchBusy = publishing || ads.some(adUploading);
  const switchBatch = (toId: string | null) => {
    if (batchBusy) return;
    const target = toId ? parked.find((b) => b.id === toId) : null;
    if (toId && !target) return;
    let next = parked.filter((b) => b.id !== toId);
    if (batchHasWork) {
      next = [
        {
          id: nextId(),
          name:
            batchName.trim() ||
            shareDefaultTitle ||
            `Batch · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
          savedAt: new Date().toISOString(),
          campaignId,
          adsetId,
          ads: serializeAds(ads.filter(adHasContent)),
        },
        ...next,
      ];
    }
    try {
      localStorage.setItem(PARKED_KEY, JSON.stringify(next));
    } catch {
      // Not saved — leave the current batch on screen rather than lose it.
      alert("Couldn't save this batch in the browser, so it's been left open.");
      return;
    }
    setParked(next);
    if (target) {
      setCampaignId(target.campaignId || "");
      setAdsetId(target.adsetId || "");
      const restored = restoreAds(target.ads);
      setAds(restored.length ? restored : [newAd(defaults)]);
      setBatchName(target.name);
    } else {
      setAds([newAd(defaults)]);
      setBatchName("");
    }
    setSelectedId(null);
    setRecreatedFrom(null);
    groupAdsetsRef.current.clear();
  };
  const deleteParked = (id: string) => {
    const b = parked.find((x) => x.id === id);
    if (!b) return;
    if (!confirm(`Delete the saved batch "${b.name}" (${b.ads.length} ad${b.ads.length === 1 ? "" : "s"})? This can't be undone.`)) return;
    const next = parked.filter((x) => x.id !== id);
    try {
      localStorage.setItem(PARKED_KEY, JSON.stringify(next));
    } catch {}
    setParked(next);
  };

  const readyCount = ads.filter((a) => !validateAd(a) && a.phase !== "done").length;
  const allDone = ads.length > 0 && ads.every((a) => a.phase === "done");
  const ctaLabel = useMemo(
    () =>
      defaults?.ctaOptions.find((c) => c.value === selected?.copy.cta)?.label || "Shop now",
    [defaults, selected]
  );

  const identityName = selected?.partnership
    ? selected.sponsorLabel || "creator"
    : defaults?.pageName || "Your page";
  const identitySub = selected?.partnership
    ? `Paid partnership · ${defaults?.pageName || "brand"}`
    : "Sponsored";

  // Existing-post ads have no uploaded slots — preview the post's own media
  // (a carousel post previews its cover image, which is what the CDN returns).
  const postMedia: { previewUrl: string; kind: AssetKind; thumbUrl: string | null } | null =
    selected?.format === "post" && selected.igPost?.mediaUrl
      ? {
          previewUrl: selected.igPost.mediaUrl,
          kind: selected.igPost.mediaType === "VIDEO" ? "video" : "image",
          thumbUrl: selected.igPost.thumbnailUrl,
        }
      : null;
  const feedMedia = postMedia || selected?.feed;
  const verticalMedia = postMedia || selected?.vertical || selected?.feed;
  /** Edited playback for the IG previews: the cut, plus text at the right moments. */
  const editFor = (slot: SlotState | null | undefined) =>
    !postMedia && slot?.kind === "video" && (hasText(slot) || slot.edit)
      ? {
          clips: slot.edit?.clips ?? null,
          muted: !!slot.edit?.muted,
          overlay: hasText(slot)
            ? (time: number) => (
                <TextOverlayLayer
                  overlays={slot.overlays!}
                  frameW={slot.frameW!}
                  frameH={slot.frameH!}
                  time={time}
                />
              )
            : undefined,
        }
      : undefined;

  return (
    <div>
      <div className="flex items-center gap-1 mb-5">
        <button
          onClick={() => {
            setTab("create");
            router.replace("/ads");
          }}
          className={`px-4 py-1.5 rounded-md text-sm transition-colors ${
            tab === "create" ? "bg-gray-900 text-white font-medium" : "text-gray-600 hover:bg-gray-100"
          }`}
        >
          Create
        </button>
        <button
          onClick={() => {
            setTab("review");
            router.replace("/ads?review=1");
          }}
          className={`px-4 py-1.5 rounded-md text-sm transition-colors flex items-center gap-1.5 ${
            tab === "review" ? "bg-gray-900 text-white font-medium" : "text-gray-600 hover:bg-gray-100"
          }`}
        >
          Review
          {pendingCount > 0 && (
            <span className="min-w-[18px] h-[18px] rounded-full bg-red-500 text-white text-[10px] font-medium flex items-center justify-center px-1">
              {pendingCount}
            </span>
          )}
        </button>
      </div>

      {cropRequest && (
        <CropDialog
          key={cropRequest.id}
          file={cropRequest.file}
          aspect={cropRequest.aspect}
          aspectOptions={cropRequest.target === "feed" ? FEED_ASPECTS : undefined}
          allowUncropped={!cropRequest.reframe}
          onCancel={() => setCropQueue((q) => q.slice(1))}
          onCropped={(cropped, usedAspect) => {
            const { localId: id, target, reframe } = cropRequest;
            setCropQueue((q) => q.slice(1));
            const kind = cropped.type.startsWith("video/") ? "video" : "image";
            if (target === "card") addCardUpload(id, kind, cropped);
            else {
              const prevEdit = reframe
                ? adsRef.current.find((a) => a.localId === id)?.[target]?.edit
                : undefined;
              if (target === "feed") updateAd(id, { feedAspect: usedAspect });
              beginUpload(id, target, kind, cropped);
              if (prevEdit?.clips.length) {
                // Cuts are timestamps, so they still apply to the reframed clip.
                setAds((prev) =>
                  prev.map((a) =>
                    a.localId === id && a[target]
                      ? { ...a, [target]: { ...a[target]!, edit: prevEdit } }
                      : a
                  )
                );
              }
            }
          }}
        />
      )}

      {textEdit &&
        (() => {
          const ad = ads.find((a) => a.localId === textEdit.localId);
          const slot = ad?.[textEdit.role];
          if (!slot) return null;
          return (
            <VideoEditor
              videoUrl={slot.previewUrl}
              initialOverlays={slot.overlays || []}
              initialEdit={slot.edit ?? null}
              vertical={textEdit.role === "vertical"}
              onCancel={() => setTextEdit(null)}
              onSave={(result) => {
                setTextEdit(null);
                saveEdit(textEdit.localId, textEdit.role, result);
              }}
            />
          );
        })()}

      {showNewAdset && campaign && (
        <NewAdsetDialog
          campaignId={campaign.id}
          campaignName={campaign.name}
          onCancel={() => setShowNewAdset(false)}
          onCreated={(adset) => {
            setShowNewAdset(false);
            // Show it straight away, then reconcile with Meta in the
            // background — the campaigns fetch takes a second or two.
            setTargets((prev) =>
              prev
                ? {
                    ...prev,
                    campaigns: prev.campaigns.map((c) =>
                      c.id === campaign.id ? { ...c, adsets: [adset, ...c.adsets] } : c
                    ),
                  }
                : prev
            );
            setAdsetId(adset.id);
            fetchTargets({ campaignId: campaign.id, adset });
          }}
        />
      )}

      {defaults && !defaults.canPublish && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-4 text-[13px] text-amber-800">
          <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <span>
            The Meta access token can read campaigns but can&apos;t create ads yet (missing{" "}
            <code className="font-mono">ads_management</code>). You can build and save drafts;
            generate a new system-user token with ads_management + Page access to publish.
          </span>
        </div>
      )}

      {tab === "review" ? (
        <ReviewQueue
          isAdmin={isAdmin}
          onQueueCount={setPendingCount}
          focusDraftId={focusDraftId}
          onRecreate={recreateDraft}
        />
      ) : (
        <div className="space-y-4">
          {recreatedFrom && (
            <div className="flex items-start gap-2 bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 text-[13px] text-blue-900">
              <Copy className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <span className="flex-1">
                Copied <span className="font-medium">{recreatedFrom}</span> into a new ad — same
                creative and copy. Change what you need (the link, usually), then publish.
              </span>
              <button
                onClick={() => setRecreatedFrom(null)}
                className="text-blue-400 hover:text-blue-700 flex-shrink-0"
                aria-label="Dismiss"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {/* Batches — name this one, set it aside, reopen a saved one */}
          <div className="flex items-center gap-2 flex-wrap">
            <input
              value={batchName}
              onChange={(e) => setBatchName(e.target.value.slice(0, 60))}
              placeholder="Name this batch"
              aria-label="Batch name"
              className="w-44 border border-gray-300 rounded-md px-2.5 py-1 text-[12.5px] bg-white"
            />
            <button
              onClick={() => switchBatch(null)}
              disabled={!batchHasWork || batchBusy}
              title={
                batchBusy
                  ? "Wait for uploads or publishing to finish"
                  : "Keeps this batch exactly as it is and opens an empty one. Reopen it any time."
              }
              className="flex items-center gap-1 border border-gray-300 rounded-md px-2.5 py-1 text-[12.5px] text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="h-3.5 w-3.5" /> Save &amp; start a new batch
            </button>
            {parked.length > 0 && (
              <span className="text-[11px] uppercase tracking-wide text-gray-400 ml-2">Saved</span>
            )}
            {parked.map((b) => (
              <span
                key={b.id}
                className="flex items-center border border-gray-200 rounded-full bg-white text-[12px] text-gray-700"
              >
                <button
                  onClick={() => switchBatch(b.id)}
                  disabled={batchBusy}
                  title={
                    batchHasWork
                      ? "Open this batch — the current one is saved in its place"
                      : "Open this batch"
                  }
                  className="pl-3 pr-1.5 py-1 hover:text-gray-900 disabled:opacity-50"
                >
                  {b.name} <span className="text-gray-400">· {b.ads.length}</span>
                </button>
                <button
                  onClick={() => deleteParked(b.id)}
                  aria-label={`Delete saved batch ${b.name}`}
                  className="pr-2 pl-0.5 py-1 text-gray-300 hover:text-red-600"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          {/* Top bar — destination + batch */}
          <div className="bg-white border border-gray-200 rounded-lg px-4 py-2.5 flex items-end gap-3 flex-wrap">
            <div>
              <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                Campaign
              </label>
              <select
                value={campaignId}
                onChange={(e) => {
                  setCampaignId(e.target.value);
                  setAdsetId("");
                }}
                className="w-64 border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] bg-white"
              >
                <option value="">
                  {loadingTargets ? "Loading…" : "Select campaign"}
                </option>
                {visibleCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.effective_status === "PAUSED" ? "(paused)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                Ad set
              </label>
              <select
                value={adsetId}
                onChange={(e) => {
                  if (e.target.value === NEW_ADSET_OPTION) {
                    setShowNewAdset(true);
                    return;
                  }
                  setAdsetId(e.target.value);
                }}
                disabled={!campaign}
                className="w-56 border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] bg-white disabled:bg-gray-50 disabled:text-gray-400"
              >
                <option value="">Select ad set</option>
                {visibleAdsets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} {a.effective_status === "PAUSED" ? "(paused)" : ""}
                  </option>
                ))}
                {isAdmin && campaign && (
                  <option value={NEW_ADSET_OPTION}>+ New ad set…</option>
                )}
              </select>
            </div>
            <div className="flex items-center gap-3 pb-2">
              <button
                onClick={() => fetchTargets()}
                title="Refresh campaigns"
                className="text-gray-400 hover:text-gray-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingTargets ? "animate-spin" : ""}`} />
              </button>
              <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showPaused}
                  onChange={(e) => setShowPaused(e.target.checked)}
                  className="h-3 w-3 rounded border-gray-300"
                />
                Show paused
              </label>
              {loadError && <span className="text-[11px] text-red-600">{loadError}</span>}
            </div>

            <div className="self-stretch w-px bg-gray-200 mx-1 hidden sm:block" />
            <div
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) e.preventDefault();
              }}
              onDrop={(e) => {
                if (!e.dataTransfer.files.length) return;
                e.preventDefault();
                bulkAdd(Array.from(e.dataTransfer.files));
              }}
            >
              <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                Ads in this batch
                <span className="normal-case tracking-normal text-gray-300">
                  {" "}
                  · drop files here for one ad each
                </span>
              </label>
              <div className="flex items-center gap-1.5 flex-wrap">
              {ads.map((ad) => (
                <button
                  key={ad.localId}
                  onClick={() => setSelectedId(ad.localId)}
                  className={`flex items-center gap-1.5 border rounded-md pl-1.5 pr-2 py-1 transition-colors ${
                    ad.localId === selectedId
                      ? "bg-gray-100 border-gray-400"
                      : "border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  <div className="w-5 h-5 rounded bg-gray-100 overflow-hidden flex-shrink-0">
                    {(() => {
                      const chip = adThumb(ad);
                      return chip ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={chip} alt="" className="w-full h-full object-cover" />
                      ) : null;
                    })()}
                  </div>
                  {(() => {
                    // Flag not-ready ads up front so the publish count adds up.
                    const notReady = ad.phase === "idle" ? validateAd(ad) : null;
                    return (
                      <span
                        className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                          ad.phase === "error"
                            ? "bg-red-500"
                            : ad.phase === "done"
                              ? "bg-emerald-500"
                              : ad.phase === "working"
                                ? "bg-blue-500 animate-pulse"
                                : ad.phase === "queued"
                                  ? "bg-gray-400"
                                  : notReady
                                  ? "bg-amber-400"
                                  : "bg-gray-300"
                        }`}
                        title={ad.phase === "idle" ? notReady ?? "Ready" : ad.phaseMsg}
                      />
                    );
                  })()}
                  {splitting && (
                    <span
                      className="text-[10px] font-medium text-gray-500 bg-gray-100 rounded px-1"
                      title={`New ad set: ${splitTargetName(ad.localId)}`}
                    >
                      #{splitTargetName(ad.localId).match(/(\d+)$/)?.[1]}
                    </span>
                  )}
                  <span className="text-[12px] font-medium text-gray-800 truncate max-w-[130px]">
                    {ad.adName || "Untitled ad"}
                  </span>
                  {ads.length > 1 && ad.phase !== "done" && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAds((prev) => prev.filter((x) => x.localId !== ad.localId));
                        if (selectedId === ad.localId) setSelectedId(null);
                      }}
                      className="text-gray-300 hover:text-red-500 flex-shrink-0"
                      aria-label="Remove ad"
                    >
                      <X className="h-3 w-3" />
                    </span>
                  )}
                </button>
              ))}
              <button
                onClick={() => {
                  const ad = newAd(defaults);
                  setAds((prev) => [...prev, ad]);
                  setSelectedId(ad.localId);
                }}
                className="border border-dashed border-gray-300 rounded-md px-2.5 py-1 text-[12px] text-gray-500 hover:text-gray-800 hover:border-gray-400 flex items-center gap-1"
              >
                <Plus className="h-3 w-3" /> Add ad
              </button>
              <label
                title="One ad per file, using this ad's copy and link"
                className="border border-dashed border-gray-300 rounded-md px-2.5 py-1 text-[12px] text-gray-500 hover:text-gray-800 hover:border-gray-400 flex items-center gap-1 cursor-pointer"
              >
                <UploadCloud className="h-3 w-3" /> Bulk add
                <input
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    bulkAdd(Array.from(e.target.files || []));
                    e.target.value = "";
                  }}
                />
              </label>
              </div>
            </div>
          </div>

          {/* Editor */}
          <div className="bg-white border border-gray-200 rounded-lg p-4">
            {!selected ? (
              <p className="text-sm text-gray-400 py-16 text-center">Add an ad to get started</p>
            ) : (
              <>
                <div className="flex items-end justify-between gap-3 mb-4 flex-wrap">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                      Ad name
                    </label>
                    <input
                      value={selected.adName}
                      onChange={(e) =>
                        updateAd(selected.localId, {
                          adName: e.target.value,
                          // Clearing the field hands naming back to the auto-namer.
                          adNameAuto: !e.target.value.trim(),
                        })
                      }
                      placeholder="Auto: @handle // product // video // file"
                      title="Named automatically from the partner handle, media type, file, then the products picked below. Type to override; clear to go back to automatic."
                      className="border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] font-medium w-72"
                    />
                  </div>
                  <div
                    className={`flex items-center gap-2 pb-1 ${
                      selected.format === "post" ? "hidden" : ""
                    }`}
                  >
                    <span className="text-[12.5px] text-gray-600">Partnership ad</span>
                    <button
                      onClick={() =>
                        updateAd(selected.localId, { partnership: !selected.partnership })
                      }
                      className={`w-9 h-5 rounded-full relative transition-colors ${
                        selected.partnership ? "bg-gray-900" : "bg-gray-300"
                      }`}
                      aria-label="Toggle partnership ad"
                    >
                      <span
                        className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${
                          selected.partnership ? "left-[18px]" : "left-0.5"
                        }`}
                      />
                    </button>
                    {selected.partnership && (
                      <>
                        {defaults?.partners.length ? (
                          <PartnerPicker
                            partners={defaults.partners}
                            value={selected.sponsorId}
                            onPick={(partner) =>
                              updateAd(selected.localId, {
                                sponsorId: partner?.sponsorId || "",
                                sponsorLabel: partner?.label || "",
                              })
                            }
                          />
                        ) : null}
                        <input
                          value={selected.sponsorId}
                          onChange={(e) =>
                            updateAd(selected.localId, { sponsorId: e.target.value })
                          }
                          placeholder="Partner IG user ID"
                          className="border border-gray-300 rounded-md px-2 py-1.5 text-[12.5px] w-40"
                        />
                      </>
                    )}
                  </div>
                </div>

                {/* Products the ad promotes → written into the automatic ad
                    name, which the inventory app reads to tie spend to products. */}
                <div className="mb-4">
                  <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                    Products in this ad
                  </label>
                  <ProductPicker
                    value={selected.copy.products || []}
                    onChange={(products) => updateCopy(selected.localId, { products })}
                    disabled={selected.phase !== "idle" && selected.phase !== "error"}
                  />
                  {(() => {
                    // Reuse another ad's products (same outfit, different hook)
                    // or push this ad's products across the batch.
                    const locked = selected.phase !== "idle" && selected.phase !== "error";
                    const mine = selected.copy.products || [];
                    const myKey = productSetKey(mine);
                    const others = [...productSets.entries()].filter(([key]) => key !== myKey);
                    const openCount = ads.filter((a) => a.phase !== "done").length;
                    if (!others.length && !(mine.length && openCount > 1)) return null;
                    return (
                      <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                        {others.length > 0 && (
                          <span className="text-[11px] text-gray-400">Same as</span>
                        )}
                        {others.map(([key, set]) => {
                          const thumb = adThumb(set.ads[0]);
                          const label = set.products.map(productRefLabel).join(", ");
                          const names = set.ads.map((a) => a.adName || "Untitled ad").join("\n");
                          return (
                            <button
                              key={key}
                              type="button"
                              disabled={locked}
                              onClick={() =>
                                updateCopy(selected.localId, { products: [...set.products] })
                              }
                              title={`${label}\n\nOn ${set.ads.length} ad${set.ads.length === 1 ? "" : "s"}:\n${names}`}
                              className="inline-flex items-center gap-1.5 border border-gray-300 rounded-full pl-1 pr-2.5 py-0.5 text-[12px] text-gray-700 hover:border-gray-500 disabled:opacity-50 disabled:cursor-not-allowed max-w-[260px]"
                            >
                              <span className="w-4 h-4 rounded-full bg-gray-100 overflow-hidden flex-shrink-0">
                                {thumb ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={thumb} alt="" className="w-full h-full object-cover" />
                                ) : null}
                              </span>
                              <span className="truncate">{label}</span>
                              {set.ads.length > 1 && (
                                <span className="text-[10px] text-gray-400 flex-shrink-0">
                                  ×{set.ads.length}
                                </span>
                              )}
                            </button>
                          );
                        })}
                        {mine.length > 0 && openCount > 1 && (
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() =>
                              setAds((prev) =>
                                prev.map((a) =>
                                  a.phase === "done"
                                    ? a
                                    : { ...a, copy: { ...a.copy, products: [...mine] } }
                                )
                              )
                            }
                            title="Replaces the products on every unpublished ad in the batch with these. Text, link and button are left alone."
                            className="text-[12px] text-gray-500 hover:text-gray-800 border border-gray-300 rounded-full px-2.5 py-0.5 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Copy className="h-3 w-3" /> Use on all {openCount} ads
                          </button>
                        )}
                      </div>
                    );
                  })()}
                  <p className="mt-1 text-[11px] text-gray-400">
                    {selected.adNameAuto
                      ? "Added to the end of the ad name so inventory can see which products this ad pushes. Duplicates made in Ads Manager keep it."
                      : "The name is custom, so these are not added to it — put the product names in the name yourself."}
                  </p>
                </div>

                <div className="flex items-center gap-1 mb-3">
                  {(["single", "carousel", "post"] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => updateAd(selected.localId, { format: f })}
                      className={`px-3 py-1 rounded-md text-[12px] transition-colors flex items-center gap-1 ${
                        selected.format === f
                          ? "bg-gray-900 text-white font-medium"
                          : "text-gray-600 hover:bg-gray-100 border border-gray-200"
                      }`}
                    >
                      {f === "post" && <Instagram className="h-3 w-3" />}
                      {f === "single"
                        ? "Single image/video"
                        : f === "carousel"
                          ? "Carousel"
                          : "Existing Instagram post"}
                    </button>
                  ))}
                </div>

                {selected.format === "post" ? (
                  <div className="mb-4">
                    <div className="flex items-baseline justify-between mb-2">
                      <label className="text-[10px] uppercase tracking-wide text-gray-400">
                        Pick a post to promote
                      </label>
                      {selected.igPost?.permalink && (
                        <a
                          href={selected.igPost.permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11.5px] text-gray-400 hover:text-gray-700 inline-flex items-center gap-0.5"
                        >
                          view selected post on Instagram <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <IgPostPicker
                      selectedId={selected.igPost?.id || null}
                      onSelect={(item) =>
                        setAds((prev) =>
                          prev.map((a) =>
                            a.localId === selected.localId
                              ? {
                                  ...a,
                                  igPost: item,
                                  // The post's own caption is the ad text; mirror
                                  // it into copy so the preview matches what ships.
                                  copy: { ...a.copy, primaryText: item.caption || "" },
                                }
                              : a
                          )
                        )
                      }
                    />
                    <p className="text-[11px] text-gray-400 mt-2">
                      The post keeps its own caption, likes and comments — you only choose the
                      button and destination below. Posts Meta marks ineligible (e.g. licensed
                      music) are greyed out.
                    </p>
                  </div>
                ) : selected.format === "single" ? (
                  <div className="flex gap-4 mb-4 flex-wrap">
                    <CreativeSlot
                      label={
                        <span className="inline-flex items-center gap-1.5">
                          Feed ·
                          <span
                            className="inline-flex rounded border border-gray-300 overflow-hidden"
                            title={
                              selected.feed
                                ? "Remove the creative to change its ratio"
                                : "Ratio for the next upload — 4:5 fills more of the Instagram feed"
                            }
                          >
                            {FEED_ASPECTS.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={!!selected.feed}
                                onClick={() => updateAd(selected.localId, { feedAspect: opt })}
                                className={`px-1.5 py-0.5 text-[10.5px] disabled:cursor-default ${
                                  closeToAspect(selected.feedAspect, opt)
                                    ? "bg-gray-900 text-white"
                                    : "bg-white text-gray-500 hover:bg-gray-50 disabled:hover:bg-white"
                                }`}
                              >
                                {ratioLabel(opt)}
                              </button>
                            ))}
                          </span>
                          {closeToAspect(selected.feedAspect, 1) ? "(square)" : "(portrait)"}
                        </span>
                      }
                      slot={selected.feed}
                      wide
                      aspect={selected.feedAspect}
                      onFile={(f) => handleFile(selected.localId, "feed", f)}
                      onClear={() => updateAd(selected.localId, { feed: null })}
                      onEditText={() => setTextEdit({ localId: selected.localId, role: "feed" })}
                      onReframe={() => reframeSlot(selected.localId, "feed")}
                      onMediaAspect={(ratio) => {
                        // Reloaded drafts don't carry a ratio — pick it up from the media.
                        const found = FEED_ASPECTS.find((a) => closeToAspect(ratio, a));
                        if (found && found !== selected.feedAspect) {
                          updateAd(selected.localId, { feedAspect: found });
                        }
                      }}
                    />
                    <CreativeSlot
                      label="Stories & Reels · 9:16 (optional)"
                      slot={selected.vertical}
                      onFile={(f) => handleFile(selected.localId, "vertical", f)}
                      onClear={() => updateAd(selected.localId, { vertical: null })}
                      onEditText={() => setTextEdit({ localId: selected.localId, role: "vertical" })}
                      onReframe={() => reframeSlot(selected.localId, "vertical")}
                    />
                    {selected.vertical && selected.feed && selected.vertical.kind !== selected.feed.kind && (
                      <p className="text-[11.5px] text-red-600 self-end">
                        Both slots must be the same media type (Meta limitation).
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mb-4">
                    <label className="text-xs text-gray-500 block mb-1.5">
                      Cards ({selected.cards.length}/10) · square 1:1, min 600×600, videos ≤60s ·
                      optional 9:16 per card for stories/reels (all cards or none)
                    </label>
                    <div className="space-y-2">
                      {selected.cards.map((c, i) => (
                        <div
                          key={c.cardId}
                          className="flex items-center gap-2.5 border border-gray-200 rounded-md p-2"
                        >
                          <span className="text-[11px] text-gray-400 w-4 text-center flex-shrink-0">
                            {i + 1}
                          </span>
                          <div className="w-12 h-12 rounded bg-gray-100 overflow-hidden flex-shrink-0 relative">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={
                                c.slot.kind === "image"
                                  ? c.slot.previewUrl
                                  : c.slot.thumbUrl || c.slot.previewUrl
                              }
                              alt=""
                              className="w-full h-full object-cover"
                            />
                            {c.slot.uploading && (
                              <span className="absolute inset-0 bg-black/50 text-white text-[10px] flex items-center justify-center">
                                {c.slot.progress}%
                              </span>
                            )}
                            {c.slot.error && (
                              <span
                                className="absolute inset-0 bg-red-600/70 text-white flex items-center justify-center"
                                title={c.slot.error}
                              >
                                <AlertTriangle className="h-4 w-4" />
                              </span>
                            )}
                          </div>
                          <input
                            value={c.headline}
                            onChange={(e) =>
                              updateCard(selected.localId, c.cardId, { headline: e.target.value })
                            }
                            placeholder="Card headline (optional)"
                            className="border border-gray-300 rounded-md px-2 py-1 text-[12px] flex-1 min-w-0"
                          />
                          <input
                            value={c.link}
                            onChange={(e) =>
                              updateCard(selected.localId, c.cardId, { link: e.target.value })
                            }
                            placeholder="Card link (defaults to ad URL)"
                            className="border border-gray-300 rounded-md px-2 py-1 text-[12px] flex-1 min-w-0"
                          />
                          {c.vertical ? (
                            <div
                              className="relative w-8 h-12 rounded overflow-hidden bg-gray-900 flex-shrink-0"
                              title="9:16 for stories/reels"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={
                                  c.vertical.kind === "image"
                                    ? c.vertical.previewUrl
                                    : c.vertical.thumbUrl || c.vertical.previewUrl
                                }
                                alt=""
                                className="w-full h-full object-cover"
                              />
                              {c.vertical.uploading && (
                                <span className="absolute inset-0 bg-black/50 text-white text-[9px] flex items-center justify-center">
                                  {c.vertical.progress}%
                                </span>
                              )}
                              {c.vertical.error && (
                                <span
                                  className="absolute inset-0 bg-red-600/70 text-white flex items-center justify-center"
                                  title={c.vertical.error}
                                >
                                  <AlertTriangle className="h-3 w-3" />
                                </span>
                              )}
                              <button
                                onClick={() => clearCardVertical(selected.localId, c.cardId)}
                                className="absolute top-0 right-0 bg-black/60 text-white rounded-bl px-1 text-[9px] leading-3"
                                aria-label="Remove 9:16"
                              >
                                ×
                              </button>
                            </div>
                          ) : (
                            <label
                              className="w-8 h-12 border border-dashed border-gray-300 rounded text-[9px] text-gray-400 hover:text-gray-700 hover:border-gray-400 flex items-center justify-center cursor-pointer flex-shrink-0"
                              title="Add a 9:16 version for stories/reels (all cards or none)"
                            >
                              9:16
                              <input
                                type="file"
                                accept="image/*,video/*"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) handleCardVerticalFile(selected.localId, c.cardId, f);
                                  e.target.value = "";
                                }}
                              />
                            </label>
                          )}
                          <span className="flex flex-col flex-shrink-0">
                            <button
                              onClick={() => moveCard(selected.localId, c.cardId, -1)}
                              disabled={i === 0}
                              className="text-gray-300 hover:text-gray-700 disabled:opacity-30"
                              aria-label="Move card up"
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => moveCard(selected.localId, c.cardId, 1)}
                              disabled={i === selected.cards.length - 1}
                              className="text-gray-300 hover:text-gray-700 disabled:opacity-30"
                              aria-label="Move card down"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                          </span>
                          <button
                            onClick={() => removeCard(selected.localId, c.cardId)}
                            className="text-gray-300 hover:text-red-500 flex-shrink-0"
                            aria-label="Remove card"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                      {selected.cards.length < 10 && (
                        <label className="border border-dashed border-gray-300 rounded-md px-3 py-2.5 text-[12.5px] text-gray-500 hover:text-gray-800 hover:border-gray-400 flex items-center gap-1.5 cursor-pointer w-fit">
                          <UploadCloud className="h-3.5 w-3.5" /> Add card
                          <input
                            type="file"
                            accept="image/*,video/*"
                            multiple
                            className="hidden"
                            onChange={(e) => {
                              for (const f of Array.from(e.target.files || [])) {
                                handleCardFile(selected.localId, f);
                              }
                              e.target.value = "";
                            }}
                          />
                        </label>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-2.5">
                      <span className="text-[12px] text-gray-500">Card order</span>
                      {([false, true] as const).map((v) => (
                        <button
                          key={String(v)}
                          onClick={() => updateAd(selected.localId, { letMetaOrder: v })}
                          className={`px-2.5 py-1 rounded-md text-[11.5px] transition-colors ${
                            selected.letMetaOrder === v
                              ? "bg-gray-900 text-white font-medium"
                              : "text-gray-600 hover:bg-gray-100 border border-gray-200"
                          }`}
                        >
                          {v ? "Let Meta optimize" : "Keep my order"}
                        </button>
                      ))}
                      <span className="text-[11px] text-gray-400">No end card either way.</span>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-1.5 flex-wrap mb-3">
                  <span className="text-[11px] text-gray-400">Presets</span>
                  {presets.map((p) => (
                    <span
                      key={p.name}
                      className="group inline-flex items-center gap-1 border border-gray-300 rounded-full pl-2.5 pr-1.5 py-0.5 text-[12px] text-gray-700 hover:border-gray-500 cursor-pointer"
                      onClick={() => updateCopy(selected.localId, p.copy)}
                    >
                      {p.name}
                      <X
                        className="h-3 w-3 text-gray-300 group-hover:text-gray-500 hover:!text-red-500"
                        onClick={(e) => {
                          e.stopPropagation();
                          deletePreset(p.name);
                        }}
                      />
                    </span>
                  ))}
                  <button
                    onClick={savePreset}
                    className="text-[12px] text-gray-400 hover:text-gray-700 border border-dashed border-gray-300 rounded-full px-2.5 py-0.5"
                  >
                    + Save preset
                  </button>
                  {ads.filter((a) => a.phase !== "done").length > 1 && (
                    <button
                      onClick={() => {
                        const { copy, partnership, sponsorId, sponsorLabel } = selected;
                        setAds((prev) =>
                          prev.map((a) =>
                            a.phase === "done"
                              ? a
                              : { ...a, copy: { ...copy }, partnership, sponsorId, sponsorLabel }
                          )
                        );
                      }}
                      title="Copies this ad's text, link, button and partnership to every unpublished ad in the batch"
                      className="text-[12px] text-gray-500 hover:text-gray-800 border border-gray-300 rounded-full px-2.5 py-0.5 flex items-center gap-1"
                    >
                      <Copy className="h-3 w-3" /> Use this copy on all{" "}
                      {ads.filter((a) => a.phase !== "done").length} ads
                    </button>
                  )}
                </div>

                <CollectionBar lib={templateLib} />

                {selected.format === "post" ? (
                  <>
                    <label className="text-xs text-gray-500 block mb-1">
                      Caption (from the post — not editable)
                    </label>
                    <p className="w-full border border-gray-200 bg-gray-50 rounded-md px-2.5 py-1.5 text-[13px] text-gray-600 mb-3 whitespace-pre-wrap max-h-24 overflow-y-auto">
                      {selected.igPost?.caption || (
                        <span className="text-gray-400">
                          {selected.igPost ? "This post has no caption" : "Pick a post above"}
                        </span>
                      )}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs text-gray-500">Primary text</label>
                      <TemplateActions
                        lib={templateLib}
                        fieldType="primaryText"
                        value={selected.copy.primaryText}
                        onInsert={(v) => updateCopy(selected.localId, { primaryText: v })}
                      />
                    </div>
                    <textarea
                      value={selected.copy.primaryText}
                      onChange={(e) => updateCopy(selected.localId, { primaryText: e.target.value })}
                      rows={3}
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] mb-3 resize-y"
                      placeholder="The main ad text…"
                    />
                  </>
                )}
                <div className="grid grid-cols-2 gap-3 mb-3">
                  {/* An existing-post creative carries no headline or
                      description — Meta renders the organic post as-is. */}
                  {selected.format !== "post" && (
                    <>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs text-gray-500">Headline (required)</label>
                          <TemplateActions
                            lib={templateLib}
                            fieldType="headline"
                            value={selected.copy.headline}
                            onInsert={(v) => updateCopy(selected.localId, { headline: v })}
                          />
                        </div>
                        <input
                          value={selected.copy.headline}
                          onChange={(e) => updateCopy(selected.localId, { headline: e.target.value })}
                          className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px]"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs text-gray-500">Description (optional)</label>
                          <TemplateActions
                            lib={templateLib}
                            fieldType="description"
                            value={selected.copy.description}
                            onInsert={(v) => updateCopy(selected.localId, { description: v })}
                          />
                        </div>
                        <input
                          value={selected.copy.description}
                          onChange={(e) =>
                            updateCopy(selected.localId, { description: e.target.value })
                          }
                          className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px]"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs text-gray-500">Website URL</label>
                      <TemplateActions
                        lib={templateLib}
                        fieldType="link"
                        value={selected.copy.link}
                        onInsert={(v) => updateCopy(selected.localId, { link: v })}
                      />
                    </div>
                    <input
                      value={selected.copy.link}
                      onChange={(e) => updateCopy(selected.localId, { link: e.target.value })}
                      placeholder="https://…"
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 block mb-1">Call to action</label>
                    <select
                      value={selected.copy.cta}
                      onChange={(e) => updateCopy(selected.localId, { cta: e.target.value })}
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] bg-white"
                    >
                      {(defaults?.ctaOptions || [{ value: "SHOP_NOW", label: "Shop now" }]).map(
                        (c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                </div>
                <label className="text-xs text-gray-500 block mb-1">URL parameters</label>
                <input
                  value={selected.copy.urlTags}
                  onChange={(e) => updateCopy(selected.localId, { urlTags: e.target.value })}
                  placeholder="utm_source=facebook&utm_medium=paid"
                  className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[13px] font-mono"
                />
                <p className="text-[11px] text-gray-400 mt-3">
                  Advantage+ creative enhancements are opted out automatically. Everything
                  autosaves locally — a refresh never loses work.
                </p>
              </>
            )}
          </div>

          {/* Preview — under the editor */}
            <div className="bg-white border border-gray-200 rounded-lg p-4">
              <div className="flex gap-8 justify-center flex-wrap">
                {selected?.format === "carousel" ? (
                  <>
                    <IgCarouselPreview
                      copy={selected.copy}
                      ctaLabel={ctaLabel}
                      identityName={identityName}
                      identitySub={identitySub}
                      cards={
                        selected.cards.length
                          ? selected.cards.map((c) => ({
                              mediaUrl: c.slot.previewUrl,
                              mediaKind: c.slot.kind,
                              posterUrl: c.slot.thumbUrl,
                              headline: c.headline,
                            }))
                          : [{ mediaUrl: null, mediaKind: null }]
                      }
                    />
                    {selected.cards.some((c) => c.vertical?.r2Url) && (
                      <IgReelsPreview
                        copy={selected.copy}
                        ctaLabel={ctaLabel}
                        identityName={identityName}
                        identitySub={identitySub}
                        mediaUrl={selected.cards[0]?.vertical?.previewUrl || null}
                        mediaKind={selected.cards[0]?.vertical?.kind || null}
                        posterUrl={selected.cards[0]?.vertical?.thumbUrl}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <IgFeedPreview
                      copy={selected?.copy || emptyCopy(defaults)}
                      ctaLabel={ctaLabel}
                      identityName={identityName}
                      identitySub={identitySub}
                      mediaUrl={feedMedia?.previewUrl || null}
                      mediaKind={feedMedia?.kind || null}
                      posterUrl={feedMedia?.thumbUrl}
                      edit={editFor(selected?.feed)}
                    />
                    <IgReelsPreview
                      copy={selected?.copy || emptyCopy(defaults)}
                      ctaLabel={ctaLabel}
                      identityName={identityName}
                      identitySub={identitySub}
                      mediaUrl={verticalMedia?.previewUrl || null}
                      mediaKind={verticalMedia?.kind || null}
                      posterUrl={verticalMedia?.thumbUrl}
                      edit={editFor(selected?.vertical || selected?.feed)}
                      isFallback={!postMedia && !selected?.vertical && !!selected?.feed}
                    />
                  </>
                )}
              </div>
              <p className="text-[11px] text-gray-400 text-center mt-3">
                {selected?.format === "carousel"
                  ? "Live preview · feed carousel (scroll the cards)"
                  : "Live preview · feed and stories/reels"}
              </p>
            </div>

            {/* Creator approval — share the batch before it goes to Meta */}
            <CreatorApproval
              shareableCount={shareableCount}
              defaultTitle={shareDefaultTitle}
              brandName={defaults?.pageName || null}
              disabled={publishing}
              buildItems={buildShareItems}
              matchCount={(items) => adsForShareItems(items).size}
              onRemove={(items) => {
                const drop = adsForShareItems(items);
                if (!drop.size) return;
                setAds((prev) => {
                  const next = prev.filter((a) => !drop.has(a.localId));
                  return next.length ? next : [newAd(defaults)];
                });
                if (selectedId && drop.has(selectedId)) setSelectedId(null);
              }}
            />

            {/* Publish — under the preview */}
            <div className="bg-white border border-gray-200 rounded-lg p-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div>
                <p className="text-[13px] font-semibold text-gray-900">
                  {allDone
                    ? `${ads.length} ad${ads.length === 1 ? "" : "s"} ${isAdmin ? "published" : "submitted"}`
                    : `${readyCount} ad${readyCount === 1 ? "" : "s"} ready`}
                  {adset
                    ? splitting
                      ? ` → ${splitGroupCount} new ad set${splitGroupCount === 1 ? "" : "s"}${
                          splitGroupCount > 1 ? ` (${splitSizes.join(" + ")})` : ""
                        }`
                      : ` → ${adset.name}`
                    : ""}
                </p>
                <p className="text-[11.5px] text-gray-500">
                  {campaign ? campaign.name : "Pick a campaign and ad set"}
                  {splitting &&
                    adset &&
                    splitStem &&
                    (() => {
                      const names = Array.from(
                        new Set(
                          ads.filter((a) => a.phase !== "done").map((a) => splitTargetName(a.localId))
                        )
                      );
                      if (!names.length) return null;
                      const last = names[names.length - 1].match(/(\d+)$/)?.[1];
                      return (
                        <>
                          <br />
                          {names.length > 1 ? `${names[0]}–${last}` : names[0]}, each a copy of{" "}
                          {adset.name}&apos;s settings ·{" "}
                          {splitNewCustomers ? "new customers only" : "all audiences"}
                        </>
                      );
                    })()}
                  {publishing && publishGap > 0 && (
                    <>
                      <br />
                      Ads go out {PUBLISH_GAPS.find(([s]) => s === publishGap)?.[1].toLowerCase()} — keep this
                      tab open.
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                {ads.some((a) => a.phase === "done" && a.metaAdId) && targets && (
                  <a
                    href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${targets.accountId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-[12px] text-gray-500 hover:text-gray-800"
                  >
                    Open Ads Manager <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {ads.some((a) => a.phase === "done") && !allDone && (
                  <button
                    onClick={() => {
                      setAds([newAd(defaults)]);
                      setSelectedId(null);
                      groupAdsetsRef.current.clear();
                    }}
                    className="text-[12px] text-gray-500 hover:text-gray-800 flex items-center gap-1"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> Start a new batch
                  </button>
                )}
                {!allDone && isAdmin && (
                  <label className="flex items-center gap-1.5 text-[12px] text-gray-500">
                    Ad sets
                    <select
                      value={splitSize}
                      onChange={(e) => setSplitSize(Number(e.target.value))}
                      disabled={publishing}
                      className="border border-gray-300 rounded-md px-1.5 py-1 text-[12px] bg-white"
                    >
                      <option value={0}>All into selected</option>
                      {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                        <option key={n} value={n}>
                          New, {n} ads each
                        </option>
                      ))}
                    </select>
                    {splitting && (
                      <input
                        value={splitBaseName}
                        onChange={(e) => setSplitBaseName(e.target.value)}
                        disabled={publishing}
                        placeholder={splitStem || "Ad set name"}
                        title="Ad set name; each new set gets a number after it"
                        className="w-48 border border-gray-300 rounded-md px-2 py-1 text-[12px]"
                      />
                    )}
                  </label>
                )}
                {!allDone && isAdmin && splitting && (
                  <label
                    className="flex items-center gap-1.5 text-[12px] text-gray-500 cursor-pointer"
                    title="Customer lifecycle for the new ad sets. On: acquire new customers (existing customers excluded). Off: conversions from all audiences."
                  >
                    <input
                      type="checkbox"
                      checked={splitNewCustomers}
                      onChange={(e) => setSplitNewCustomers(e.target.checked)}
                      disabled={publishing}
                      className="h-3.5 w-3.5 accent-gray-900"
                    />
                    New customers only
                  </label>
                )}
                {!allDone && isAdmin && (
                  <label
                    className="flex items-center gap-1.5 text-[12px] text-gray-500"
                    title="Wait between ads so a big batch doesn't hit Meta's API-call limit. Keep the tab open while it runs."
                  >
                    Pace
                    <select
                      value={publishGap}
                      onChange={(e) => setPublishGap(Number(e.target.value))}
                      disabled={publishing}
                      className="border border-gray-300 rounded-md px-1.5 py-1 text-[12px] bg-white"
                    >
                      {PUBLISH_GAPS.map(([s, label]) => (
                        <option key={s} value={s}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!allDone &&
                  (isAdmin ? (
                    <div className="inline-flex border border-gray-300 rounded-full overflow-hidden text-[12px]">
                      <button
                        onClick={() => setPublishLive(true)}
                        className={`px-3.5 py-1 ${publishLive ? "bg-gray-900 text-white" : "text-gray-500"}`}
                      >
                        Live
                      </button>
                      <button
                        onClick={() => setPublishLive(false)}
                        className={`px-3.5 py-1 ${!publishLive ? "bg-gray-900 text-white" : "text-gray-500"}`}
                      >
                        Paused
                      </button>
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-gray-500 max-w-[260px]">
                      Your ads are saved for admin review — nothing goes to Meta until approved.
                    </p>
                  ))}
                {allDone ? (
                  <>
                    <span className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-600">
                      <CheckCircle2 className="h-4 w-4" />
                      {isAdmin ? "Published" : "Submitted"}
                    </span>
                    <button
                      onClick={() => {
                        setAds([newAd(defaults)]);
                        setSelectedId(null);
                        groupAdsetsRef.current.clear();
                      }}
                      className="bg-gray-900 text-white rounded-lg px-6 py-2.5 text-[13px] font-semibold flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors"
                    >
                      Start a new batch
                    </button>
                  </>
                ) : (
                  <>
                  {publishing && (
                    <button
                      onClick={() => {
                        stopPublishRef.current = true;
                      }}
                      className="text-[12px] text-gray-500 hover:text-gray-800 flex items-center gap-1"
                      title="Finish the ad that's going out now, leave the rest in the batch"
                    >
                      <Pause className="h-3.5 w-3.5" /> Stop after this ad
                    </button>
                  )}
                  <button
                    onClick={publishAll}
                    disabled={publishing || !adset || readyCount === 0}
                    className="bg-gray-900 text-white rounded-lg px-6 py-2.5 text-[13px] font-semibold disabled:opacity-40 flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors"
                  >
                    {publishing && <Loader2 className="h-4 w-4 animate-spin" />}
                    {isAdmin
                      ? `Publish ${readyCount || ""} ad${readyCount === 1 ? "" : "s"}`
                      : "Submit for approval"}
                  </button>
                  </>
                )}
              </div>
            </div>
            {ads.some((a) => a.phase !== "idle") && (
              <ul className="border-t border-gray-100 mt-3 pt-3 space-y-1.5">
                {ads
                  .filter((a) => a.phase !== "idle")
                  .map((a) => (
                    <li key={a.localId} className="flex items-center gap-2 text-[12.5px]">
                      {a.phase === "queued" && (
                        <span className="w-3.5 h-3.5 flex items-center justify-center flex-shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-gray-400" />
                        </span>
                      )}
                      {a.phase === "working" && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500 flex-shrink-0" />
                      )}
                      {a.phase === "done" && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 flex-shrink-0" />
                      )}
                      {a.phase === "error" && (
                        <AlertTriangle className="h-3.5 w-3.5 text-red-500 flex-shrink-0" />
                      )}
                      <span className="font-medium text-gray-800 truncate max-w-[240px]">
                        {a.adName || "Untitled ad"}
                      </span>
                      <span className={a.phase === "error" ? "text-red-600" : "text-gray-500"}>
                        {a.phaseMsg}
                      </span>
                      {a.phase === "done" && a.metaAdId && targets && (
                        <a
                          href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${targets.accountId}&selected_ad_ids=${a.metaAdId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-gray-400 hover:text-gray-700 flex items-center gap-0.5"
                        >
                          view <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </li>
                  ))}
              </ul>
            )}
            </div>
        </div>
      )}
    </div>
  );
}

function CreativeSlot({
  label,
  slot,
  wide,
  aspect,
  onFile,
  onClear,
  onEditText,
  onReframe,
  onMediaAspect,
}: {
  label: ReactNode;
  slot: SlotState | null;
  wide?: boolean;
  /** Wide slots only: box ratio (width / height), 1 for square, 4/5 for portrait. */
  aspect?: number;
  onFile: (file: File) => void;
  onClear: () => void;
  /** Videos only: open the text-on-video editor */
  onEditText?: () => void;
  /** Reopen the crop dialog on the slot's current media (zoom / recrop). */
  onReframe?: () => void;
  /** Reports the native ratio of the slot's media once it has loaded. */
  onMediaAspect?: (ratio: number) => void;
}) {
  const textSupported = useMemo(() => canBurnInText(), []);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const box = wide
    ? { width: 160, height: Math.round(160 / (aspect || 1)) }
    : { width: 106, height: 188 };

  return (
    <div className="text-center">
      <div
        onClick={() => !slot && inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files?.[0];
          if (file) onFile(file);
        }}
        style={box}
        className={`rounded-lg overflow-hidden relative ${
          slot
            ? "bg-gray-100"
            : `border-2 border-dashed cursor-pointer flex flex-col items-center justify-center gap-1.5 ${
                dragOver ? "border-gray-500 bg-gray-50" : "border-gray-300 bg-gray-50/50"
              }`
        }`}
      >
        {slot ? (
          <>
            {slot.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={slot.previewUrl}
                alt=""
                className="w-full h-full object-cover"
                onLoad={(e) => {
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                  if (w && h) onMediaAspect?.(w / h);
                }}
              />
            ) : (
              <video
                src={slot.previewUrl}
                poster={slot.thumbUrl || undefined}
                className="w-full h-full object-cover"
                muted
                playsInline
                loop
                autoPlay
                onLoadedMetadata={(e) => {
                  const { videoWidth: w, videoHeight: h } = e.currentTarget;
                  if (w && h) onMediaAspect?.(w / h);
                }}
              />
            )}
            {hasText(slot) ? (
              <TextOverlayLayer overlays={slot.overlays!} frameW={slot.frameW!} frameH={slot.frameH!} />
            ) : null}
            {slot.edit?.clips.length ? (
              <span className="absolute top-1.5 left-1.5 bg-black/60 text-white rounded-full px-1.5 py-0.5 text-[9.5px] font-medium">
                Edited · {formatTime(outputDuration(slot.edit.clips)).replace(/\.\d$/, "")}
                {slot.edit.muted ? " · muted" : ""}
              </span>
            ) : null}
            {slot.kind === "video" && onEditText && !slot.uploading && !slot.error && (
              <button
                onClick={onEditText}
                disabled={!textSupported}
                title={
                  textSupported
                    ? "Trim, cut and add text to this video"
                    : "Video editing needs a recent Chrome or Safari"
                }
                className="absolute bottom-1.5 left-1.5 bg-black/60 hover:bg-black/75 disabled:opacity-50 text-white rounded-full px-2 py-1 text-[10px] font-medium flex items-center gap-1"
              >
                <Type className="h-3 w-3" />
                Edit video
              </button>
            )}
            {slot.uploading && (
              <div className="absolute inset-x-0 bottom-0 bg-black/60 text-white text-[10px] py-0.5">
                Uploading {slot.progress}%
              </div>
            )}
            {slot.error && (
              <div className="absolute inset-x-0 bottom-0 bg-red-600/90 text-white text-[10px] py-0.5 px-1">
                {slot.error}
              </div>
            )}
            {onReframe && !slot.uploading && !slot.error && (
              <button
                onClick={onReframe}
                disabled={hasText(slot)}
                title={
                  hasText(slot)
                    ? "Remove the text first — it won't line up after a reframe"
                    : "Reframe: zoom in or recrop this creative"
                }
                className="absolute top-1.5 right-8 bg-black/50 hover:bg-black/70 disabled:opacity-40 disabled:hover:bg-black/50 text-white rounded-full p-1"
                aria-label="Reframe creative"
              >
                <Crop className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={onClear}
              className="absolute top-1.5 right-1.5 bg-black/50 hover:bg-black/70 text-white rounded-full p-1"
              aria-label="Remove creative"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </>
        ) : (
          <>
            <UploadCloud className="h-5 w-5 text-gray-400" />
            <span className="text-[10.5px] text-gray-400 px-2">Drop file or click</span>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
            e.target.value = "";
          }}
        />
      </div>
      <p className="text-[11px] text-gray-500 mt-1.5">{label}</p>
    </div>
  );
}

/** Native pixel size and duration of a video, read from its metadata. */
function videoSize(url: string): Promise<{ w: number; h: number; duration: number } | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () =>
      resolve(
        v.videoWidth && v.videoHeight
          ? { w: v.videoWidth, h: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0 }
          : null
      );
    v.onerror = () => resolve(null);
    v.src = url;
  });
}
