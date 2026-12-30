// Shared types for the Ad Launcher (/ads page + /api/ads routes).

export interface AdsetSummary {
  id: string;
  name: string;
  status: string;
  effective_status: string;
  daily_budget: string | null;
  lifetime_budget: string | null;
}

export interface CampaignSummary {
  id: string;
  name: string;
  status: string;
  effective_status: string;
  objective: string | null;
  /** True when the campaign holds the budget (CBO) — the scaling destination */
  cbo: boolean;
  adsets: AdsetSummary[];
}

export interface TargetsResponse {
  accountId: string;
  campaigns: CampaignSummary[];
}

/** Read-only summary of the setup a new ad set will inherit from a template. */
export interface AdsetTemplate {
  campaignId: string;
  campaignName: string;
  /** OUTCOME_SALES, CONVERSIONS… — decides which optimization goals are legal */
  objective: string | null;
  /** True when the campaign holds the budget (CBO) — ad sets must not set one */
  campaignBudgetOptimization: boolean;
  /** Campaign-level bid strategy, e.g. COST_CAP */
  bidStrategy: string | null;
  /** True when bidStrategy makes a per-ad-set bid/cost cap mandatory */
  requiresBidAmount: boolean;
  /** Ad set the settings were read from (null when the campaign has none yet) */
  sourceAdsetId: string | null;
  sourceAdsetName: string | null;
  /** Every ad set in the campaign, newest first — pickable as the source */
  sourceOptions: { id: string; name: string }[];
  /** Prefilled values for the editable fields */
  name: string;
  countries: string[];
  /** Cost cap / bid in account cents; null when not applicable */
  bidAmount: number | null;
  /** Daily budget in account cents; null under CBO */
  dailyBudget: number | null;
  /**
   * Attribution the source ad set runs. Click and engaged-view windows are
   * copied; view-through is an explicit choice because Ads Manager duplicates
   * carry it silently and Meta won't let it be changed after creation.
   */
  attribution: { clickDays: number; engagedViewDays: number | null; sourceHasViewThrough: boolean };
  /**
   * "Acquire new customers" for the new ad set. On by default; `available`
   * is false when no ad set in the account has the customer lists it needs.
   */
  newCustomers: {
    available: boolean;
    /** True when the source ad set itself already acquires new customers */
    onSource: boolean;
    /** Ad set whose customer lists are used when the source has none */
    listsFrom: string | null;
    /** e.g. "10 customer lists excluded" */
    detail: string;
  };
  /** Plain-English lines describing what gets copied verbatim */
  inherited: string[];
}

export interface CreateAdsetRequest {
  campaignId: string;
  /** Ad set to copy the setup from; defaults to the newest in the campaign */
  sourceAdsetId?: string | null;
  name: string;
  countries: string[];
  bidAmount?: number | null;
  dailyBudget?: number | null;
  /** Also count 1-day view-through conversions. Default false (account standard). */
  viewThrough?: boolean;
  /**
   * Acquire new customers only (excludes existing customers). Default true;
   * false takes conversions from all audiences even if the source excludes them.
   */
  newCustomersOnly?: boolean;
  status: "ACTIVE" | "PAUSED";
}

export interface PartnerIdentity {
  /** Instagram user id used as instagram_branded_content.sponsor_id */
  sponsorId: string;
  /** Display label, e.g. "@handle" or the id when the handle isn't readable */
  label: string;
}

export interface LauncherDefaults {
  accountId: string;
  /** Brand identity detected from the account's most recent ads */
  pageId: string | null;
  pageName: string | null;
  instagramUserId: string | null;
  /** Partner creator identities seen on existing partnership ads */
  partners: PartnerIdentity[];
  suggestedLink: string | null;
  suggestedUrlTags: string | null;
  ctaOptions: { value: string; label: string }[];
  /** True when the token holds ads_management (publishing possible) */
  canPublish: boolean;
  /** Non-fatal errors hit while assembling defaults (for troubleshooting) */
  diagnostics: string[];
}

/** One row of the ad launcher's product catalogue (/api/ads/products). */
export interface AdCatalogProduct {
  id: string;
  title: string;
  color: string | null;
  status: "active" | "draft";
  type: string | null;
  image: string | null;
}

/** A Shopify colourway an ad promotes (id = numeric product id). */
export interface AdProductRef {
  id: string;
  title: string;
  color?: string | null;
}

export interface AdCopy {
  primaryText: string;
  headline: string;
  description: string;
  link: string;
  cta: string;
  urlTags: string;
  /**
   * Carousel only: true = let Meta reorder cards for performance
   * (multi_share_optimized); false/absent = keep the authored order.
   */
  multiShareOptimized?: boolean;
  /**
   * Products the ad promotes. Their titles are written into the automatic ad
   * name, which the inventory app reads to tie spend to products. Kept inside
   * copy (jsonb) so no schema change is needed; Meta never sees it.
   */
  products?: AdProductRef[];
}

export type AssetRole = "feed" | "vertical" | "card";
export type AssetKind = "image" | "video";

export type OverlayFont = "sans-bold" | "sans" | "serif" | "serif-italic";

/**
 * A static text box burned into a video. Geometry is relative to the video
 * frame so it maps 1:1 from the editor onto the full-resolution render.
 */
export interface TextOverlay {
  id: string;
  /** May contain newlines; each line is centred. */
  text: string;
  font: OverlayFont;
  /** CSS colour, e.g. "#ffffff" */
  color: string;
  /** Centre of the text block, as fractions (0–1) of frame width / height */
  x: number;
  y: number;
  /** Font size as a fraction of frame width */
  size: number;
  /**
   * When the text shows, in seconds of the edited (output) video. Undefined
   * start/end mean the beginning/end, so untimed text covers the whole video.
   */
  start?: number;
  end?: number;
}

/** A kept range of the source video, in source seconds. */
export interface VideoClip {
  id: string;
  start: number;
  end: number;
}

/**
 * Cuts applied to a video: `clips` play in array order (ranges may overlap or
 * repeat). A single clip spanning the whole source is the same as no edit.
 */
export interface VideoEdit {
  clips: VideoClip[];
  /** Drop the audio track entirely */
  muted?: boolean;
}

export interface DraftAsset {
  role: AssetRole;
  kind: AssetKind;
  /** Public R2 URL of the uploaded file */
  fileUrl: string;
  /** Public R2 URL of the poster frame (videos only) */
  thumbnailUrl?: string | null;
  /** Carousel cards only: position in the deck (0-based) */
  order?: number;
  /** Carousel cards only: optional per-card headline (~35 chars on FB) */
  cardHeadline?: string | null;
  /** Carousel cards only: per-card destination; falls back to the ad link */
  cardLink?: string | null;
  /**
   * Carousel cards only: optional 9:16 variant for stories/reels placements.
   * Either every card has one or none do (Meta customizes the whole set).
   */
  verticalFileUrl?: string | null;
  verticalThumbnailUrl?: string | null;
  /**
   * Existing-post ads only: the organic IG media id promoted via the
   * creative's source_instagram_media_id. When set, nothing is uploaded to
   * Meta — fileUrl/thumbnailUrl hold the post's IG CDN preview for the UI.
   */
  sourceInstagramMediaId?: string | null;
  /** Existing-post ads only: permalink to the organic post */
  instagramPermalink?: string | null;
  /**
   * Feed/vertical videos with burned-in text: fileUrl is the rendered file,
   * originalFileUrl the clean upload, so the text can be edited and re-rendered
   * without stacking on top of itself.
   */
  originalFileUrl?: string | null;
  originalThumbnailUrl?: string | null;
  textOverlays?: TextOverlay[] | null;
  /** Cuts/reorder/mute applied to originalFileUrl to produce fileUrl */
  videoEdit?: VideoEdit | null;
  /** Native size of the original video, which overlay geometry is relative to */
  frameWidth?: number | null;
  frameHeight?: number | null;
}

/** One organic post from the brand's IG account (GET /api/ads/ig-media). */
export interface IgMediaItem {
  id: string;
  mediaType: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  /** FEED, REELS, STORY… — null on very old media */
  mediaProductType: string | null;
  mediaUrl: string | null;
  /** Videos only: poster image */
  thumbnailUrl: string | null;
  permalink: string | null;
  caption: string | null;
  timestamp: string | null;
  /** null = Meta didn't report eligibility (treat as promotable) */
  eligibleToBoost: boolean | null;
}

export interface IgMediaResponse {
  media: IgMediaItem[];
  /** Cursor for the next page, or null when exhausted */
  nextCursor: string | null;
}

export interface SubmitDraftRequest {
  adName: string;
  campaignId: string;
  campaignName: string;
  adsetId: string;
  adsetName: string;
  pageId: string;
  instagramUserId: string | null;
  partnershipSponsorId: string | null;
  partnershipSponsorLabel: string | null;
  assets: DraftAsset[];
  copy: AdCopy;
}

export type DraftStatus =
  | "pending"
  | "approved"
  | "changes_requested"
  | "direct"
  | "publishing"
  | "failed";

export interface AdDraft extends SubmitDraftRequest {
  id: string;
  status: DraftStatus;
  feedback: string | null;
  metaAdId: string | null;
  publishError: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
}

export interface PublishResponse {
  ok: boolean;
  adId?: string;
  creativeId?: string;
  error?: string;
}

/** Copy fields that can be saved as reusable templates (subset of AdCopy keys). */
export type TemplateFieldType = "primaryText" | "headline" | "description" | "link";

/** A saved piece of copy. It has no name of its own — the content is the template. */
export interface AdTemplate {
  id: string;
  collectionId: string;
  fieldType: TemplateFieldType;
  content: string;
}

/**
 * A folder in the shared template library. Folders nest via parentId
 * (null = top level), e.g. "Between Hours" › "Whitelisting".
 */
export interface AdTemplateCollection {
  id: string;
  name: string;
  parentId: string | null;
  templates: AdTemplate[];
}

// ---- Scaling a proven ad into another ad set on its existing post ----

/** What a live ad looks like to the "Scale to CBO" dialog. */
export interface PromotableAd {
  adId: string;
  adName: string;
  adsetId: string;
  adsetName: string | null;
  campaignId: string;
  campaignName: string | null;
  creativeId: string;
  /** effective_object_story_id — the page post the ad runs on; null when Meta has none */
  postId: string | null;
  /** effective_instagram_media_id — where the ad's Instagram comments live */
  instagramMediaId: string | null;
  pageId: string | null;
  instagramUserId: string | null;
  /** Partnership sponsor, as Meta reports it or from our own records; null for brand ads */
  partnershipSponsorId: string | null;
  /** The sponsor's Facebook page, when Meta reports it on the source ad */
  partnershipSponsorPageId: string | null;
  /** True when the ad is tagged as a partnership but we could not recover the sponsor */
  partnershipUnresolved: boolean;
  /**
   * How the creative was built, which decides whether its post can be reused:
   * "post" — a plain page post (object_story_spec video/link/photo): reusing the
   *   post keeps engagement. "customised" — asset_feed_spec (separate feed and
   *   vertical assets): Meta's exposed post is a thumbnail stub and its Instagram
   *   post is an ad post, so NO route keeps engagement (verified 2026-11-19).
   *   "existing-post" — already built on a post with no spec of its own.
   */
  creativeKind: "post" | "customised" | "existing-post";
  /** True when scaling on the existing post really carries the engagement over */
  keepsEngagement: boolean;
  /** Where the ad sends people now; null when it has no link */
  landingUrl: string | null;
  urlTags: string | null;
  /** False when the link belongs to an existing post and can't be swapped */
  canChangeLanding: boolean;
  /** True when a new link still runs on the same Instagram post (link is on the button) */
  relinkKeepsPost: boolean;
}

export interface PromoteAdRequest {
  adId: string;
  adsetId: string;
  /** New ad's name; defaults to the source ad's name */
  name?: string | null;
  status: "ACTIVE" | "PAUSED";
  /**
   * "post" (default) re-runs the ad on its existing post, keeping engagement —
   * only legal when keepsEngagement. "copy" rebuilds the creative from the
   * source's own with creative enhancements off: same media, new post,
   * engagement starts at zero.
   */
  mode?: "post" | "copy";
  /**
   * Send the new ad to a different landing page. Builds a new creative with
   * the link swapped, so it is a new post and engagement starts at zero.
   */
  landingUrl?: string | null;
}

export interface PromoteAdResult {
  adId: string;
  creativeId: string;
  postId: string;
}
