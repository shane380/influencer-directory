/**
 * Shared shapes for "share a batch with the creator for approval": the Ad
 * Launcher snapshots its batch into ad_share_batches, the creator reviews it
 * on the public /ad-review/<token> page.
 */

export type ShareFormat = "single" | "carousel" | "post";

export interface ShareAsset {
  role: "feed" | "vertical" | "card";
  kind: "image" | "video";
  fileUrl: string;
  thumbnailUrl: string | null;
  /** Carousel cards only */
  order?: number;
  cardHeadline?: string | null;
  verticalFileUrl?: string | null;
  verticalThumbnailUrl?: string | null;
}

export interface ShareCopy {
  primaryText: string;
  headline: string;
  description: string;
  cta: string;
}

/** What the launcher sends for each ad when creating a link. */
export interface ShareItemInput {
  /** Stable identity of the ad's media, to match a reply back to the batch */
  mediaKey: string;
  /** Internal ad name — shown to the team only, never to the creator */
  adName: string;
  /** True = whitelisted: runs from the creator's handle as a partnership ad */
  partnership: boolean;
  sponsorLabel: string | null;
  format: ShareFormat;
  assets: ShareAsset[];
  copy: ShareCopy;
}

export interface ShareItem extends ShareItemInput {
  id: string;
}

export interface ShareDecision {
  decision: "approved" | "declined";
  feedback: string | null;
}

export type ShareDecisions = Record<string, ShareDecision>;

/** A share link as the team sees it. */
export interface ShareBatch {
  id: string;
  token: string;
  title: string;
  brandName: string | null;
  items: ShareItem[];
  decisions: ShareDecisions;
  respondedAt: string | null;
  createdByName: string;
  createdAt: string;
}

/** What the creator's page receives — no internal names or media keys. */
export interface PublicShareBatch {
  title: string;
  brandName: string | null;
  items: Omit<ShareItem, "adName" | "mediaKey">[];
  decisions: ShareDecisions;
  respondedAt: string | null;
}

export const SHARE_FEEDBACK_MAX = 1000;
export const SHARE_MAX_ITEMS = 60;

const isHttps = (v: unknown): v is string => typeof v === "string" && /^https:\/\//i.test(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Rebuild an item from untrusted input, keeping only known fields. Returns
 * null when the ad has nothing to show.
 */
export function cleanShareItem(raw: any): ShareItemInput | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.assets)) return null;
  const assets: ShareAsset[] = [];
  for (const a of raw.assets) {
    if (!a || !isHttps(a.fileUrl)) continue;
    if (a.role !== "feed" && a.role !== "vertical" && a.role !== "card") continue;
    if (a.kind !== "image" && a.kind !== "video") continue;
    const asset: ShareAsset = {
      role: a.role,
      kind: a.kind,
      fileUrl: a.fileUrl,
      thumbnailUrl: isHttps(a.thumbnailUrl) ? a.thumbnailUrl : null,
    };
    if (a.role === "card") {
      asset.order = typeof a.order === "number" ? a.order : assets.length;
      asset.cardHeadline = str(a.cardHeadline, 200) || null;
      asset.verticalFileUrl = isHttps(a.verticalFileUrl) ? a.verticalFileUrl : null;
      asset.verticalThumbnailUrl = isHttps(a.verticalThumbnailUrl)
        ? a.verticalThumbnailUrl
        : null;
    }
    assets.push(asset);
  }
  if (!assets.length) return null;
  const format: ShareFormat =
    raw.format === "carousel" ? "carousel" : raw.format === "post" ? "post" : "single";
  return {
    mediaKey: str(raw.mediaKey, 1000),
    adName: str(raw.adName, 300),
    partnership: raw.partnership === true,
    sponsorLabel: str(raw.sponsorLabel, 100).trim() || null,
    format,
    assets,
    copy: {
      primaryText: str(raw.copy?.primaryText, 5000),
      headline: str(raw.copy?.headline, 300),
      description: str(raw.copy?.description, 300),
      cta: str(raw.copy?.cta, 40),
    },
  };
}

/** The image that stands for an ad in lists. */
export function shareItemThumb(item: Pick<ShareItem, "assets">): string | null {
  const a = item.assets.find((x) => x.role === "feed") || item.assets[0];
  if (!a) return null;
  return a.thumbnailUrl || (a.kind === "image" ? a.fileUrl : null);
}

export function shareCounts(batch: Pick<ShareBatch, "items" | "decisions">) {
  let declined = 0;
  for (const item of batch.items) {
    if (batch.decisions[item.id]?.decision === "declined") declined++;
  }
  return { declined, approved: batch.items.length - declined };
}
