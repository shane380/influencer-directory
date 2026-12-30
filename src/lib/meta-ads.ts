// Server-side Meta Marketing API client for the Ad Launcher (/ads).
// Field shapes verified against developers.facebook.com v25.0 docs, July 2026.
import type {
  AdCopy,
  AdsetSummary,
  AdsetTemplate,
  CampaignSummary,
  CreateAdsetRequest,
  DraftAsset,
  IgMediaItem,
  IgMediaResponse,
  LauncherDefaults,
  PartnerIdentity,
  PromotableAd,
  PromoteAdRequest,
  PromoteAdResult,
  TargetsResponse,
} from "@/types/meta-ads";

const META_API_VERSION = "v25.0";
const GRAPH = `https://graph.facebook.com/${META_API_VERSION}`;

export class MetaApiError extends Error {
  code: number | null;
  userMessage: string;

  constructor(message: string, code: number | null, userMessage?: string) {
    super(message);
    this.code = code;
    this.userMessage = userMessage || message;
  }
}

function getEnv() {
  const accessToken = process.env.META_ACCESS_TOKEN;
  const adAccountId = process.env.META_AD_ACCOUNT_ID;
  if (!accessToken || !adAccountId) {
    throw new MetaApiError("META_ACCESS_TOKEN / META_AD_ACCOUNT_ID not configured", null);
  }
  const actId = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  return { accessToken, actId };
}

function extractError(data: any): MetaApiError {
  const err = data?.error || {};
  // error_user_title/msg are Meta's human-readable versions — far more
  // actionable than the generic message, so prefer them for display.
  const userMessage = err.error_user_title
    ? `${err.error_user_title}: ${err.error_user_msg || ""}`.trim()
    : err.message || "Unknown Meta API error";
  return new MetaApiError(err.message || userMessage, err.code ?? null, userMessage);
}

async function graphGet(path: string, params: Record<string, string> = {}): Promise<any> {
  const { accessToken } = getEnv();
  const qs = new URLSearchParams({ ...params, access_token: accessToken });
  const res = await fetch(`${GRAPH}/${path}?${qs}`, { cache: "no-store" });
  const data = await res.json();
  if (data.error) throw extractError(data);
  return data;
}

async function graphPost(path: string, params: Record<string, any>): Promise<any> {
  const { accessToken } = getEnv();
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    body.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  body.set("access_token", accessToken);
  const res = await fetch(`${GRAPH}/${path}`, { method: "POST", body });
  const data = await res.json();
  if (data.error) throw extractError(data);
  return data;
}

export const CTA_OPTIONS = [
  { value: "SHOP_NOW", label: "Shop now" },
  { value: "LEARN_MORE", label: "Learn more" },
  { value: "ORDER_NOW", label: "Order now" },
  { value: "GET_OFFER", label: "Get offer" },
  { value: "SIGN_UP", label: "Sign up" },
  { value: "SUBSCRIBE", label: "Subscribe" },
  { value: "CONTACT_US", label: "Contact us" },
];

export async function listTargets(): Promise<TargetsResponse> {
  const { actId } = getEnv();
  const data = await graphGet(`${actId}/campaigns`, {
    fields:
      "id,name,status,effective_status,objective,daily_budget,lifetime_budget," +
      "adsets.limit(100){id,name,status,effective_status,daily_budget,lifetime_budget}",
    filtering: JSON.stringify([
      { field: "effective_status", operator: "IN", value: ["ACTIVE", "PAUSED"] },
    ]),
    limit: "100",
  });

  const campaigns: CampaignSummary[] = (data.data || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    effective_status: c.effective_status,
    objective: c.objective || null,
    cbo: Boolean(c.daily_budget || c.lifetime_budget),
    adsets: (c.adsets?.data || [])
      .filter((a: any) => ["ACTIVE", "PAUSED"].includes(a.effective_status))
      .map((a: any) => ({
        id: a.id,
        name: a.name,
        status: a.status,
        effective_status: a.effective_status,
        daily_budget: a.daily_budget || null,
        lifetime_budget: a.lifetime_budget || null,
      })),
  }));

  return { accountId: actId.replace(/^act_/, ""), campaigns };
}

// ---- Creating ad sets in an existing campaign ----
// New ad sets clone an existing one in the same campaign rather than asking
// for a full ad-set editor: in this account every whitelisting ad set is the
// same setup with a different name/country list. Only the fields that really
// vary are editable; everything else is copied verbatim from the source.

/**
 * Targeting keys we copy forward. A whitelist rather than a blanket copy —
 * reads echo back derived fields (age_range, targeting_optimization_types)
 * that the write endpoint rejects.
 */
const WRITABLE_TARGETING_KEYS = [
  "age_min",
  "age_max",
  "genders",
  "geo_locations",
  "excluded_geo_locations",
  "targeting_automation",
  "targeting_relaxation_types",
  "publisher_platforms",
  "facebook_positions",
  "instagram_positions",
  "messenger_positions",
  "threads_positions",
  "audience_network_positions",
  "device_platforms",
  "user_os",
  "user_device",
  "locales",
  "flexible_spec",
  "exclusions",
  "interests",
  "behaviors",
  "custom_audiences",
  "excluded_custom_audiences",
  "brand_safety_content_filter_levels",
] as const;

function sanitizeTargeting(targeting: any): Record<string, any> {
  const out: Record<string, any> = {};
  for (const key of WRITABLE_TARGETING_KEYS) {
    if (targeting?.[key] !== undefined && targeting[key] !== null) out[key] = targeting[key];
  }

  // Meta now rejects explore_home without explore ("You Must Also Select
  // Instagram Explore"), but happily *returns* that pair on ad sets created
  // before the rule — so a verbatim clone of an older ad set fails. Add the
  // implied placement rather than dropping the one that was chosen.
  const ig: string[] = out.instagram_positions || [];
  if (ig.includes("explore_home") && !ig.includes("explore")) {
    out.instagram_positions = [...ig, "explore"];
  }

  return out;
}

/**
 * Used only when the chosen campaign has no ad set to copy. Mirrors the
 * "Contrast Winners // CA + USA // incremental /# of conv //" ad set in the
 * whitelisting CBO — the setup every whitelisting ad set in this account uses.
 */
const FALLBACK_ADSET_BLUEPRINT: AdsetBlueprint = {
  optimizationGoal: "OFFSITE_CONVERSIONS",
  billingEvent: "IMPRESSIONS",
  bidStrategy: null,
  bidAmount: 7000,
  bidConstraints: null,
  dailyBudget: null,
  destinationType: null,
  adSetGoal: null,
  promotedObject: { pixel_id: "680666762114076", custom_event_type: "PURCHASE" },
  attributionSpec: [
    { event_type: "CLICK_THROUGH", window_days: 7 },
    { event_type: "ENGAGED_VIDEO_VIEW", window_days: 1 },
  ],
  targeting: {
    age_min: 18,
    age_max: 65,
    genders: [2],
    geo_locations: { countries: ["US", "CA"], location_types: ["home", "recent"] },
    targeting_automation: { advantage_audience: 1, individual_setting: { age: 1, gender: 1 } },
    publisher_platforms: ["instagram", "messenger", "threads"],
    instagram_positions: [
      "stream",
      "story",
      "reels",
      "explore_home",
      "profile_feed",
      "ig_search",
    ],
    messenger_positions: ["story"],
    threads_positions: ["threads_stream"],
    device_platforms: ["mobile", "desktop"],
  },
};

interface AdsetBlueprint {
  optimizationGoal: string;
  billingEvent: string;
  /**
   * Set on the ad set only under ABO — with campaign budget optimization the
   * strategy lives on the campaign and the ad set reads back null.
   */
  bidStrategy: string | null;
  bidAmount: number | null;
  /** ROAS-goal strategies bid via a roas_average_floor instead of bid_amount */
  bidConstraints: Record<string, any> | null;
  dailyBudget: number | null;
  destinationType: string | null;
  promotedObject: Record<string, any> | null;
  attributionSpec: any[] | null;
  targeting: Record<string, any>;
  /**
   * Customer lifecycle strategy ("Acquire new customers" and its exclusion
   * lists), as Meta reports it; null when the ad set takes all audiences.
   */
  adSetGoal: Record<string, any> | null;
}

const ADSET_READ_FIELDS =
  "id,name,created_time,effective_status,optimization_goal,billing_event,bid_amount," +
  "daily_budget,destination_type,promoted_object,attribution_spec,targeting," +
  "bid_strategy,bid_constraints,ad_set_goal";

/** Meta reports each excluded audience several times over; send each once. */
function cleanAdSetGoal(goal: any): Record<string, any> {
  const out: Record<string, any> = { ...goal };
  for (const key of ["existing_customers_exclusions", "engaged_audiences_exclusions"]) {
    if (Array.isArray(out[key])) out[key] = Array.from(new Set(out[key].map(String)));
  }
  return out;
}

function toBlueprint(adset: any): AdsetBlueprint {
  const promoted = adset.promoted_object ? { ...adset.promoted_object } : null;
  // Read-only echo on promoted_object; the write endpoint rejects it.
  if (promoted) delete promoted.smart_pse_enabled;
  return {
    optimizationGoal: adset.optimization_goal || FALLBACK_ADSET_BLUEPRINT.optimizationGoal,
    billingEvent: adset.billing_event || FALLBACK_ADSET_BLUEPRINT.billingEvent,
    bidStrategy: adset.bid_strategy || null,
    bidAmount: adset.bid_amount ? Number(adset.bid_amount) : null,
    bidConstraints: adset.bid_constraints || null,
    dailyBudget: adset.daily_budget ? Number(adset.daily_budget) : null,
    // "UNDEFINED" is Meta's way of saying "no explicit destination".
    destinationType:
      adset.destination_type && adset.destination_type !== "UNDEFINED"
        ? adset.destination_type
        : null,
    promotedObject: promoted,
    attributionSpec: adset.attribution_spec || null,
    targeting: sanitizeTargeting(adset.targeting),
    adSetGoal: adset.ad_set_goal?.type != null ? cleanAdSetGoal(adset.ad_set_goal) : null,
  };
}

/**
 * Attribution for a new ad set: the source's click and engaged-view windows,
 * plus 1-day view-through only when asked for. View-through is never copied
 * silently — Ads Manager duplicates carry it, and Meta refuses to change
 * attribution after creation ("create a new adset instead").
 */
function summarizeAttribution(bp: AdsetBlueprint) {
  const spec = bp.attributionSpec || [];
  const find = (t: string) => spec.find((a: any) => a.event_type === t);
  return {
    clickDays: Number(find("CLICK_THROUGH")?.window_days) || 7,
    engagedViewDays: find("ENGAGED_VIDEO_VIEW") ? Number(find("ENGAGED_VIDEO_VIEW").window_days) || 1 : null,
    sourceHasViewThrough: !!find("VIEW_THROUGH"),
  };
}

function buildAttributionSpec(bp: AdsetBlueprint, viewThrough: boolean) {
  const a = summarizeAttribution(bp);
  const spec: { event_type: string; window_days: number }[] = [
    { event_type: "CLICK_THROUGH", window_days: a.clickDays },
  ];
  if (viewThrough) spec.push({ event_type: "VIEW_THROUGH", window_days: 1 });
  if (a.engagedViewDays) spec.push({ event_type: "ENGAGED_VIDEO_VIEW", window_days: a.engagedViewDays });
  return spec;
}

/** Bid strategies that make a per-ad-set bid/cost cap mandatory. */
const BID_AMOUNT_STRATEGIES = ["COST_CAP", "LOWEST_COST_WITH_BID_CAP"];

/**
 * Under CBO the strategy is a campaign field; under ABO it is per ad set and
 * siblings routinely differ, so fall back to whichever one the source used.
 */
function effectiveBidStrategy(campaign: any, bp: AdsetBlueprint): string | null {
  return campaign.bid_strategy || bp.bidStrategy || null;
}

async function loadCampaignAndSource(campaignId: string, sourceAdsetId?: string | null) {
  const campaign = await graphGet(campaignId, {
    fields: "id,name,objective,status,daily_budget,lifetime_budget,bid_strategy",
  });

  const list = await graphGet(`${campaignId}/adsets`, {
    fields: ADSET_READ_FIELDS,
    limit: "100",
  });
  // Newest first — the most recent ad set is the one worth cloning.
  const adsets: any[] = (list.data || []).sort((a: any, b: any) =>
    String(b.created_time || "").localeCompare(String(a.created_time || ""))
  );
  const source =
    (sourceAdsetId && adsets.find((a) => String(a.id) === String(sourceAdsetId))) ||
    adsets.find((a) => a.effective_status === "ACTIVE") ||
    adsets[0] ||
    null;

  return { campaign, adsets, source };
}

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  CA: "Canada",
  AU: "Australia",
  GB: "United Kingdom",
  NZ: "New Zealand",
};

function describeBlueprint(bp: AdsetBlueprint): string[] {
  const lines: string[] = [];
  const goal = bp.optimizationGoal.replace(/_/g, " ").toLowerCase();
  lines.push(`Optimizing for ${goal}, billed on ${bp.billingEvent.toLowerCase()}`);
  if (bp.promotedObject?.pixel_id) {
    lines.push(
      `Pixel ${bp.promotedObject.pixel_id}` +
        (bp.promotedObject.custom_event_type
          ? ` · ${String(bp.promotedObject.custom_event_type).toLowerCase()} event`
          : "")
    );
  }
  if (bp.bidConstraints?.roas_average_floor) {
    lines.push(`Minimum ROAS floor ${Number(bp.bidConstraints.roas_average_floor) / 10000}`);
  }
  const t = bp.targeting;
  const gender =
    Array.isArray(t.genders) && t.genders.length === 1
      ? t.genders[0] === 1
        ? "Men"
        : "Women"
      : "All genders";
  lines.push(`${gender}, ages ${t.age_min ?? 18}–${t.age_max ?? 65}`);
  if (t.publisher_platforms?.length) {
    lines.push(`Platforms: ${t.publisher_platforms.join(", ")}`);
  }
  if (t.instagram_positions?.length) {
    lines.push(`Instagram placements: ${t.instagram_positions.join(", ")}`);
  }
  if (t.targeting_automation?.advantage_audience === 1) {
    lines.push("Advantage+ audience on");
  }
  const audiences = (t.custom_audiences || []).length;
  const excluded = (t.excluded_custom_audiences || []).length;
  if (audiences || excluded) {
    lines.push(`${audiences} custom audience(s), ${excluded} excluded`);
  }
  return lines;
}

/** Lifecycle types that exclude existing customers (1 also excludes engaged audiences). */
const acquiresNew = (goal: any) => goal?.type === 2 || goal?.type === 1;

/**
 * The "Acquire new customers" setting for a new ad set. Meta refuses it
 * without customer lists, so when the source ad set takes all audiences the
 * lists come from the newest ad set that has them: same campaign first, then
 * anywhere in the account.
 */
async function resolveNewCustomerGoal(
  bp: AdsetBlueprint,
  adsets: any[]
): Promise<{ goal: Record<string, any>; listsFrom: string | null } | null> {
  if (acquiresNew(bp.adSetGoal)) return { goal: bp.adSetGoal!, listsFrom: null };
  const hasLists = (a: any) =>
    acquiresNew(a.ad_set_goal) && (a.ad_set_goal.existing_customers_exclusions || []).length > 0;
  let donor = adsets.find(hasLists);
  if (!donor) {
    const { actId } = getEnv();
    const list = await graphGet(`${actId}/adsets`, {
      fields: "id,name,created_time,ad_set_goal",
      effective_status: JSON.stringify(["ACTIVE"]),
      limit: "100",
    });
    donor = (list.data || [])
      .filter(hasLists)
      .sort((a: any, b: any) =>
        String(b.created_time || "").localeCompare(String(a.created_time || ""))
      )[0];
  }
  if (!donor) return null;
  return {
    goal: { ...cleanAdSetGoal(donor.ad_set_goal), type: 2 },
    listsFrom: donor.name || String(donor.id),
  };
}

function describeNewCustomerGoal(goal: Record<string, any>): string {
  const lists = (goal.existing_customers_exclusions || []).length;
  const days = Number(goal.existing_customers_auto_exclusion_retention_days) || 0;
  return [
    lists ? `${lists} customer list${lists === 1 ? "" : "s"} excluded` : "",
    days ? `buyers from the last ${days} days excluded` : "",
    goal.type === 1 ? "engaged audiences excluded" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Everything the "New ad set" dialog needs to prefill itself. */
export async function getAdsetTemplate(
  campaignId: string,
  sourceAdsetId?: string | null
): Promise<AdsetTemplate> {
  const { campaign, adsets, source } = await loadCampaignAndSource(campaignId, sourceAdsetId);
  const bp = source ? toBlueprint(source) : FALLBACK_ADSET_BLUEPRINT;

  const cbo = Boolean(campaign.daily_budget || campaign.lifetime_budget);
  const bidStrategy = effectiveBidStrategy(campaign, bp);
  const requiresBidAmount = Boolean(bidStrategy && BID_AMOUNT_STRATEGIES.includes(bidStrategy));
  const newCustomers = await resolveNewCustomerGoal(bp, adsets);

  return {
    campaignId: String(campaign.id),
    campaignName: campaign.name || "",
    objective: campaign.objective || null,
    campaignBudgetOptimization: cbo,
    bidStrategy,
    requiresBidAmount,
    sourceAdsetId: source ? String(source.id) : null,
    sourceAdsetName: source?.name || null,
    sourceOptions: adsets.map((a) => ({ id: String(a.id), name: a.name || a.id })),
    name: source?.name || "",
    countries: bp.targeting.geo_locations?.countries || [],
    bidAmount: requiresBidAmount ? bp.bidAmount : null,
    dailyBudget: cbo ? null : bp.dailyBudget,
    attribution: summarizeAttribution(bp),
    newCustomers: {
      available: !!newCustomers,
      onSource: acquiresNew(bp.adSetGoal),
      listsFrom: newCustomers?.listsFrom || null,
      detail: newCustomers ? describeNewCustomerGoal(newCustomers.goal) : "",
    },
    inherited: describeBlueprint(bp),
  };
}

/**
 * Create an ad set in an existing campaign, cloning a sibling's setup.
 * Only name, countries, bid and budget come from the caller — the rest is
 * re-read from Meta at create time so a stale client can't smuggle settings in.
 */
export async function createAdset(
  input: CreateAdsetRequest,
  opts: { validateOnly?: boolean } = {}
): Promise<AdsetSummary> {
  const { actId } = getEnv();
  const name = input.name?.trim();
  if (!name) throw new MetaApiError("Give the ad set a name", null);
  const countries = (input.countries || []).map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!countries.length) throw new MetaApiError("Pick at least one country", null);

  const { campaign, adsets, source } = await loadCampaignAndSource(
    input.campaignId,
    input.sourceAdsetId
  );
  const bp = source ? toBlueprint(source) : FALLBACK_ADSET_BLUEPRINT;

  const cbo = Boolean(campaign.daily_budget || campaign.lifetime_budget);
  const bidStrategy = effectiveBidStrategy(campaign, bp);
  const requiresBidAmount = Boolean(bidStrategy && BID_AMOUNT_STRATEGIES.includes(bidStrategy));

  const targeting = {
    ...bp.targeting,
    geo_locations: {
      ...(bp.targeting.geo_locations || {}),
      countries,
    },
  };

  const params: Record<string, any> = {
    name,
    campaign_id: input.campaignId,
    optimization_goal: bp.optimizationGoal,
    billing_event: bp.billingEvent,
    targeting,
    status: input.status === "ACTIVE" ? "ACTIVE" : "PAUSED",
  };
  if (bp.promotedObject) params.promoted_object = bp.promotedObject;
  params.attribution_spec = buildAttributionSpec(bp, !!input.viewThrough);
  if (bp.destinationType) params.destination_type = bp.destinationType;
  // Customer lifecycle: new customers only unless the caller opts out, in
  // which case nothing is sent and the ad set takes all audiences.
  if (input.newCustomersOnly !== false) {
    const newCustomers = await resolveNewCustomerGoal(bp, adsets);
    if (!newCustomers) {
      throw new MetaApiError(
        "No ad set in this account acquires new customers yet, so there are no customer lists to copy — switch this ad set to all audiences, or set one up in Ads Manager first",
        null
      );
    }
    params.ad_set_goal = newCustomers.goal;
  }

  // Only ABO ad sets carry their own strategy; sending one under CBO is an error.
  if (!cbo && bp.bidStrategy) params.bid_strategy = bp.bidStrategy;
  if (bp.bidConstraints) params.bid_constraints = bp.bidConstraints;

  if (requiresBidAmount) {
    const bid = input.bidAmount ?? bp.bidAmount;
    if (!bid || bid <= 0) {
      throw new MetaApiError(`This ad set bids with ${bidStrategy} — set a cost cap`, null);
    }
    params.bid_amount = Math.round(bid);
  }

  // Under campaign budget optimization the budget lives on the campaign;
  // sending one here is an error, not an override.
  if (!cbo) {
    const budget = input.dailyBudget ?? bp.dailyBudget;
    if (!budget || budget <= 0) {
      throw new MetaApiError("This campaign has no shared budget — set a daily budget", null);
    }
    params.daily_budget = Math.round(budget);
  }

  if (opts.validateOnly) params.execution_options = ["validate_only"];

  const created = await graphPost(`${actId}/adsets`, params);

  return {
    id: String(created.id || ""),
    name,
    status: params.status,
    effective_status: params.status,
    daily_budget: params.daily_budget ? String(params.daily_budget) : null,
    lifetime_budget: null,
  };
}

export async function getDefaults(): Promise<LauncherDefaults> {
  const { actId } = getEnv();

  let pageId: string | null = null;
  let pageName: string | null = null;
  let pageIgId: string | null = null;
  let instagramUserId: string | null = null;
  let suggestedLink: string | null = null;
  let suggestedUrlTags: string | null = null;
  const partnerMap = new Map<string, PartnerIdentity>();
  const diagnostics: string[] = [];
  const errMsg = (err: unknown) =>
    err instanceof MetaApiError ? err.userMessage : err instanceof Error ? err.message : String(err);

  // Brand identity comes from the page granted to the token. Pages seen on
  // existing ads are often creators' pages (whitelisting ads run under the
  // creator's identity), so ad metadata is only a last-resort fallback.
  try {
    const pages = await graphGet("me/accounts", { fields: "id,name", limit: "5" });
    const granted = pages.data?.[0];
    if (granted?.id) {
      pageId = String(granted.id);
      pageName = granted.name || null;
      const g = await graphGet(pageId, { fields: "instagram_business_account" });
      if (g.instagram_business_account?.id) {
        pageIgId = String(g.instagram_business_account.id);
        instagramUserId = pageIgId;
      }
    }
  } catch (err) {
    diagnostics.push(`granted page: ${errMsg(err)}`);
  }

  try {
    const ads = await graphGet(`${actId}/ads`, {
      fields: "id,name,created_time,creative{object_story_spec,url_tags}",
      limit: "50",
    });
    for (const ad of ads.data || []) {
      const spec = ad.creative?.object_story_spec;
      if (!spec) continue;
      if (!pageId && spec.page_id) pageId = String(spec.page_id);
      if (!instagramUserId && spec.instagram_user_id) {
        instagramUserId = String(spec.instagram_user_id);
      }
      const link = spec.link_data?.link || spec.video_data?.call_to_action?.value?.link;
      if (!suggestedLink && link) suggestedLink = link;
      if (!suggestedUrlTags && ad.creative?.url_tags) suggestedUrlTags = ad.creative.url_tags;
    }
  } catch (err) {
    console.warn("[meta-ads] Failed to scan recent ads for defaults:", err);
    diagnostics.push(`ads scan: ${errMsg(err)}`);
  }

  // Partnership sponsors seen on existing partnership ads. Read separately —
  // instagram_branded_content is not returned inside object_story_spec.
  try {
    const ads = await graphGet(`${actId}/ads`, {
      fields: "id,name,creative{instagram_branded_content}",
      limit: "50",
    });
    for (const ad of ads.data || []) {
      const sponsorId = ad.creative?.instagram_branded_content?.sponsor_id;
      if (sponsorId && !partnerMap.has(String(sponsorId))) {
        partnerMap.set(String(sponsorId), {
          sponsorId: String(sponsorId),
          label: adNameToPartnerLabel(ad.name) || String(sponsorId),
        });
      }
    }
  } catch (err) {
    console.warn("[meta-ads] Failed to scan for partnership sponsors:", err);
    diagnostics.push(`sponsor scan: ${errMsg(err)}`);
  }

  // Every creator with account-level partnership permission — the same list
  // Ads Manager's "Select partnership" dialog shows. Try each brand IG
  // candidate (page-linked first, then the identity seen on recent ads);
  // the recent-ads sponsor scan above stays as a last-resort fallback.
  const brandIgCandidates = [...new Set([pageIgId, instagramUserId].filter(Boolean))] as string[];
  for (const igId of brandIgCandidates) {
    try {
      const perms = await graphGet(`${igId}/branded_content_ad_permissions`, {
        limit: "100",
      });
      let added = 0;
      for (const p of perms.data || []) {
        if (String(p.permission_status || "").toLowerCase() !== "approved") continue;
        if (!p.creator_ig_id) continue;
        partnerMap.set(String(p.creator_ig_id), {
          sponsorId: String(p.creator_ig_id),
          label: p.creator_username ? `@${p.creator_username}` : String(p.creator_ig_id),
        });
        added++;
      }
      if (added > 0) break;
      diagnostics.push(`partnership permissions on ${igId}: 0 approved records`);
    } catch (err) {
      console.warn("[meta-ads] Failed to list partnership permissions:", err);
      diagnostics.push(`partnership permissions on ${igId}: ${errMsg(err)}`);
    }
  }

  // The brand's own accounts can show up as "sponsors" on creator-primary
  // whitelisting ads — they aren't pickable partners.
  for (const ownId of brandIgCandidates) partnerMap.delete(ownId);

  let canPublish = false;
  try {
    const perms = await graphGet("me/permissions");
    canPublish = (perms.data || []).some(
      (p: any) => p.permission === "ads_management" && p.status === "granted"
    );
  } catch {
    // Leave canPublish false; the UI shows the token banner.
  }

  return {
    accountId: actId.replace(/^act_/, ""),
    pageId,
    pageName,
    instagramUserId,
    partners: Array.from(partnerMap.values()),
    suggestedLink,
    suggestedUrlTags,
    ctaOptions: CTA_OPTIONS,
    canPublish,
    diagnostics,
  };
}

/** Best-effort creator handle out of an ad name like "wl-@handle-june-v2". */
function adNameToPartnerLabel(name: string | undefined): string | null {
  const m = name?.match(/@[\w.]+/);
  return m ? m[0] : null;
}

/** The brand IG account linked to the page granted to the token. */
async function resolveBrandIgUserId(): Promise<string> {
  const pages = await graphGet("me/accounts", { fields: "id,name", limit: "5" });
  const pageId = pages.data?.[0]?.id;
  if (!pageId) {
    throw new MetaApiError("No Facebook Page is granted to the Meta access token", null);
  }
  const page = await graphGet(String(pageId), { fields: "instagram_business_account" });
  const igId = page.instagram_business_account?.id;
  if (!igId) {
    throw new MetaApiError("The brand page has no linked Instagram business account", null);
  }
  return String(igId);
}

// ---- Partnership ads access (account-level) ----
// Same edge the partner picker reads; POST sends the in-app request the
// Ads Manager "Add partners" flow would. Docs: instagram-platform/
// instagram-api-with-facebook-login/partnership-ads/account-level-permissioning
export interface PartnershipPermissionRecord {
  creator_ig_id: string | null;
  creator_username: string | null;
  permission_status: string;
  permission_url: string | null;
}

export async function listPartnershipPermissions(): Promise<PartnershipPermissionRecord[]> {
  const igId = await resolveBrandIgUserId();
  const res = await graphGet(`${igId}/branded_content_ad_permissions`, { limit: "200" });
  return (res.data || []).map((p: any) => ({
    creator_ig_id: p.creator_ig_id ? String(p.creator_ig_id) : null,
    creator_username: p.creator_username ? String(p.creator_username) : null,
    permission_status: String(p.permission_status || "UNKNOWN").toUpperCase(),
    permission_url: p.permission_url ? String(p.permission_url) : null,
  }));
}

export async function requestPartnershipPermission(username: string): Promise<any> {
  const igId = await resolveBrandIgUserId();
  return graphPost(`${igId}/branded_content_ad_permissions`, {
    creator_instagram_username: username,
  });
}

const IG_MEDIA_FIELDS =
  "id,media_type,media_product_type,media_url,thumbnail_url,permalink,caption,timestamp";

/** List the brand IG account's organic posts (newest first, paginated). */
export async function listInstagramMedia(after?: string | null): Promise<IgMediaResponse> {
  const igUserId = await resolveBrandIgUserId();
  const params: Record<string, string> = { limit: "24" };
  if (after) params.after = after;

  // boost_eligibility_info needs extra token capabilities on some setups —
  // fall back to the plain field list rather than failing the whole picker.
  let data: any;
  try {
    data = await graphGet(`${igUserId}/media`, {
      ...params,
      fields: `${IG_MEDIA_FIELDS},boost_eligibility_info`,
    });
  } catch {
    data = await graphGet(`${igUserId}/media`, { ...params, fields: IG_MEDIA_FIELDS });
  }

  const media: IgMediaItem[] = (data.data || []).map((m: any) => ({
    id: String(m.id),
    mediaType: m.media_type,
    mediaProductType: m.media_product_type || null,
    mediaUrl: m.media_url || null,
    thumbnailUrl: m.thumbnail_url || null,
    permalink: m.permalink || null,
    caption: m.caption || null,
    timestamp: m.timestamp || null,
    eligibleToBoost:
      typeof m.boost_eligibility_info?.eligible_to_boost === "boolean"
        ? m.boost_eligibility_info.eligible_to_boost
        : null,
  }));

  return { media, nextCursor: data.paging?.cursors?.after && data.paging?.next ? data.paging.cursors.after : null };
}

/** Download a file from R2 and register it as an ad image; returns the hash. */
async function uploadImage(fileUrl: string): Promise<string> {
  const { actId, accessToken } = getEnv();
  const fileRes = await fetch(fileUrl);
  if (!fileRes.ok) throw new MetaApiError(`Could not fetch creative from storage (${fileRes.status})`, null);
  const buffer = Buffer.from(await fileRes.arrayBuffer());

  const form = new FormData();
  form.set("access_token", accessToken);
  const contentType = fileRes.headers.get("content-type") || "image/jpeg";
  // Filename must be clean (no query string) and carry a type Meta accepts.
  let filename = (fileUrl.split("/").pop() || "creative").split("?")[0];
  if (!/\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(filename)) {
    const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
    filename = `${filename || "creative"}.${ext}`;
  }
  form.set(filename, new Blob([new Uint8Array(buffer)], { type: contentType }), filename);

  const res = await fetch(`${GRAPH}/${actId}/adimages`, { method: "POST", body: form });
  const data = await res.json();
  if (data.error) throw extractError(data);
  const first = Object.values(data.images || {})[0] as any;
  if (!first?.hash) throw new MetaApiError("adimages returned no hash", null);
  return first.hash;
}

/**
 * Title for a video in Meta's library. Meta caps it below 255 characters,
 * counting multi-byte characters (™) as several, and answers a longer one with
 * the generic "Error Uploading Video". The ad keeps its full name (Meta allows
 * ~400 bytes there); only this label is trimmed, from the end, where the
 * product list sits.
 */
const VIDEO_TITLE_MAX_BYTES = 240;
export function videoTitle(adName: string, suffix: string): string {
  const tail = ` (${suffix})`;
  const budget = VIDEO_TITLE_MAX_BYTES - Buffer.byteLength(tail, "utf8");
  if (Buffer.byteLength(adName, "utf8") <= budget) return `${adName}${tail}`;
  let cut = adName;
  while (cut.length > 0 && Buffer.byteLength(`${cut}…`, "utf8") > budget) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}…${tail}`;
}

/** Register a video by URL (Meta pulls it from R2); returns the video id. */
async function uploadVideo(fileUrl: string, name: string): Promise<string> {
  const { actId } = getEnv();
  const data = await graphPost(`${actId}/advideos`, { file_url: fileUrl, name });
  if (!data.id) throw new MetaApiError("advideos returned no id", null);
  return data.id;
}

/** Poll until the video finishes processing; proceeds on timeout. */
async function waitForVideoReady(videoId: string, timeoutMs = 180_000): Promise<void> {
  const start = Date.now();
  // Every status check is an API call against the ad account's hourly limit,
  // so give the transcode a head start and poll sparingly.
  await new Promise((r) => setTimeout(r, 8000));
  while (Date.now() - start < timeoutMs) {
    const data = await graphGet(videoId, { fields: "status" });
    const status = data.status?.video_status;
    if (status === "ready") return;
    if (status === "error") {
      throw new MetaApiError("Meta could not process the video file", null);
    }
    await new Promise((r) => setTimeout(r, 12_000));
  }
  console.warn(`[meta-ads] Video ${videoId} not ready after ${timeoutMs}ms; continuing`);
}

interface UploadedAsset extends DraftAsset {
  imageHash?: string;
  videoId?: string;
  verticalImageHash?: string;
  verticalVideoId?: string;
}

export interface PushDraftInput {
  adName: string;
  adsetId: string;
  pageId: string;
  instagramUserId: string | null;
  partnershipSponsorId: string | null;
  assets: DraftAsset[];
  copy: AdCopy;
}

export interface PushDraftResult {
  adId: string;
  creativeId: string;
}

/** Full pipeline: upload media, create the creative, create the ad. */
export async function pushDraftToMeta(
  draft: PushDraftInput,
  status: "ACTIVE" | "PAUSED"
): Promise<PushDraftResult> {
  const { actId } = getEnv();

  // Existing-post ads reference the organic IG media directly — no upload,
  // no object_story_spec; the post's caption becomes the ad text.
  const existingPost = draft.assets.find((a) => a.sourceInstagramMediaId);
  if (existingPost?.sourceInstagramMediaId) {
    if (draft.partnershipSponsorId) {
      throw new MetaApiError(
        "Partnership ads can't be built from an existing post here",
        null
      );
    }
    if (!draft.instagramUserId) {
      throw new MetaApiError("The brand page has no linked Instagram account", null);
    }
    const params: Record<string, any> = {
      name: `${draft.adName} — creative`,
      object_id: draft.pageId,
      instagram_user_id: draft.instagramUserId,
      source_instagram_media_id: existingPost.sourceInstagramMediaId,
      url_tags: draft.copy.urlTags || undefined,
    };
    if (draft.copy.cta && draft.copy.link) {
      params.call_to_action = { type: draft.copy.cta, value: { link: draft.copy.link } };
    }
    const creative = await graphPost(`${actId}/adcreatives`, params);
    const ad = await graphPost(`${actId}/ads`, {
      name: draft.adName,
      adset_id: draft.adsetId,
      creative: { creative_id: creative.id },
      status,
    });
    return { adId: ad.id, creativeId: creative.id };
  }

  // For partnership ads, also resolve the creator's FB page so both the IG
  // and Facebook sponsor identities are linked on the creative.
  const sponsorPageId =
    draft.partnershipSponsorId && draft.instagramUserId
      ? await resolveSponsorPageId(draft.instagramUserId, draft.partnershipSponsorId)
      : null;

  const uploaded: UploadedAsset[] = [];
  for (const asset of draft.assets) {
    if (asset.kind === "image") {
      const up: UploadedAsset = { ...asset, imageHash: await uploadImage(asset.fileUrl) };
      if (asset.verticalFileUrl) {
        up.verticalImageHash = await uploadImage(asset.verticalFileUrl);
      }
      uploaded.push(up);
    } else {
      const videoId = await uploadVideo(asset.fileUrl, videoTitle(draft.adName, asset.role));
      let verticalVideoId: string | undefined;
      if (asset.verticalFileUrl) {
        verticalVideoId = await uploadVideo(asset.verticalFileUrl, videoTitle(draft.adName, `${asset.role} 9:16`));
      }
      await waitForVideoReady(videoId);
      if (verticalVideoId) await waitForVideoReady(verticalVideoId);
      uploaded.push({ ...asset, videoId, verticalVideoId });
    }
  }

  const creativeParams = buildCreativeParams(draft, uploaded, sponsorPageId);
  let creative: any;
  try {
    creative = await graphPost(`${actId}/adcreatives`, creativeParams);
  } catch (err) {
    // Enhancement opt-outs churn between API versions; retry without the
    // degrees_of_freedom_spec rather than failing the whole publish.
    if (err instanceof MetaApiError && creativeParams.degrees_of_freedom_spec) {
      const { degrees_of_freedom_spec: _dropped, ...rest } = creativeParams;
      creative = await graphPost(`${actId}/adcreatives`, rest);
    } else {
      throw err;
    }
  }

  const ad = await graphPost(`${actId}/ads`, {
    name: draft.adName,
    adset_id: draft.adsetId,
    creative: { creative_id: creative.id },
    status,
  });

  return { adId: ad.id, creativeId: creative.id };
}

/** The creator's FB page behind a partnership sponsor; null when unreadable. */
async function resolveSponsorPageId(
  instagramUserId: string,
  sponsorId: string
): Promise<string | null> {
  try {
    const perms = await graphGet(`${instagramUserId}/branded_content_ad_permissions`, {
      limit: "100",
    });
    const rec = (perms.data || []).find((p: any) => String(p.creator_ig_id) === sponsorId);
    return rec?.creator_fb_page_id ? String(rec.creator_fb_page_id) : null;
  } catch {
    // Optional enrichment — instagram_branded_content alone still works.
    return null;
  }
}

export async function setAdStatus(adId: string, status: "ACTIVE" | "PAUSED"): Promise<void> {
  await graphPost(adId, { status });
}

/** Where an ad sends people — the link on its creative, and its URL tags. */
export interface AdLandingPage {
  url: string | null;
  urlTags: string | null;
  /** Meta's preview of the post, when the creative came from an Instagram post */
  instagramPermalink: string | null;
}

/** The destination link a creative carries in its own spec, if it has one. */
function creativeLink(c: any): string | null {
  const spec = c?.object_story_spec || {};
  return (
    spec.link_data?.link ||
    spec.video_data?.call_to_action?.value?.link ||
    spec.link_data?.child_attachments?.[0]?.link ||
    c?.asset_feed_spec?.link_urls?.[0]?.website_url ||
    // Ads built on an Instagram post keep their link on the button alone.
    c?.call_to_action?.value?.link ||
    c?.link_url ||
    null
  );
}

/** The link on the post itself — the only place an existing-post ad has one. */
async function postLink(postId: string | null | undefined): Promise<string | null> {
  if (!postId) return null;
  try {
    const post = await graphGet(postId, {
      fields: "call_to_action,attachments{url,unshimmed_url}",
    });
    return (
      post.call_to_action?.value?.link ||
      post.attachments?.data?.[0]?.unshimmed_url ||
      post.attachments?.data?.[0]?.url ||
      null
    );
  } catch {
    // Post may not be readable with this token; the URL simply stays unknown.
    return null;
  }
}

/**
 * Read the landing page back off a live ad. The link lives in different
 * places depending on how the creative was built: single-image/video ads put
 * it in object_story_spec, placement-customised ads in asset_feed_spec, and
 * existing-post ads only on the post itself.
 */
export async function getAdLandingPage(adId: string): Promise<AdLandingPage> {
  const ad = await graphGet(adId, {
    fields:
      "creative{link_url,url_tags,instagram_permalink_url,effective_object_story_id,call_to_action," +
      "object_story_spec{link_data{link,child_attachments{link}},video_data{call_to_action}}," +
      "asset_feed_spec{link_urls}}",
  });
  const c = ad.creative || {};
  const url = creativeLink(c) || (await postLink(c.effective_object_story_id));

  return {
    url,
    urlTags: c.url_tags || null,
    instagramPermalink: c.instagram_permalink_url || null,
  };
}

// ---- Per-placement media (feed vs story/reels) ----

export interface PlacementMedia {
  kind: "video" | "image";
  /** Playable/displayable URL; null when Meta won't serve the video file */
  url: string | null;
  poster: string | null;
}

export interface AdPlacementMedia {
  feed: PlacementMedia | null;
  vertical: PlacementMedia | null;
}

/**
 * The feed and 9:16 assets behind an ad, read from Meta. Placement-customised
 * creatives carry both in asset_feed_spec, labelled feed_asset / vertical_asset
 * by the launcher (or in position order otherwise). Meta does not expose the
 * video file (`source` is empty for ad videos), so videos come back with a
 * poster only; images resolve to their CDN URL.
 */
export async function getAdPlacementMedia(adId: string): Promise<AdPlacementMedia> {
  const { actId } = getEnv();
  const ad = await graphGet(adId, {
    fields:
      "creative{object_story_spec{video_data{video_id,image_url},link_data{image_hash,picture}}," +
      "asset_feed_spec{videos{video_id,adlabels,thumbnail_url},images{hash,adlabels}}}",
  });
  const c = ad.creative || {};
  const afs = c.asset_feed_spec || {};
  const oss = c.object_story_spec || {};

  const isVertical = (a: any) =>
    (a.adlabels || []).some((l: any) => /vert|story|reel|9x16|9_16/i.test(String(l.name || "")));
  const pick = (list: any[]) => {
    if (!list?.length) return { feed: null as any, vertical: null as any };
    const vertical = list.find(isVertical) || (list.length > 1 ? list[1] : null);
    const feed = list.find((a) => a !== vertical) || list[0];
    return { feed, vertical };
  };

  if (afs.videos?.length) {
    const { feed, vertical } = pick(afs.videos);
    const poster = async (v: any) => {
      if (v?.thumbnail_url) return String(v.thumbnail_url);
      try {
        const r = await graphGet(String(v.video_id), { fields: "picture" });
        return r.picture ? String(r.picture) : null;
      } catch {
        return null;
      }
    };
    return {
      feed: feed ? { kind: "video", url: null, poster: await poster(feed) } : null,
      vertical: vertical ? { kind: "video", url: null, poster: await poster(vertical) } : null,
    };
  }

  if (afs.images?.length) {
    const { feed, vertical } = pick(afs.images);
    const hashes = [feed?.hash, vertical?.hash].filter(Boolean) as string[];
    const urls = new Map<string, string>();
    if (hashes.length) {
      const r = await graphGet(`${actId}/adimages`, {
        hashes: JSON.stringify(hashes),
        fields: "hash,url",
      });
      for (const img of r.data || []) if (img.url) urls.set(String(img.hash), String(img.url));
    }
    const toMedia = (img: any): PlacementMedia | null =>
      img ? { kind: "image", url: urls.get(String(img.hash)) || null, poster: null } : null;
    return { feed: toMedia(feed), vertical: toMedia(vertical) };
  }

  if (oss.video_data?.video_id) {
    return {
      feed: { kind: "video", url: null, poster: oss.video_data.image_url || null },
      vertical: null,
    };
  }
  if (oss.link_data?.picture || oss.link_data?.image_hash) {
    let url: string | null = oss.link_data.picture || null;
    if (!url && oss.link_data.image_hash) {
      try {
        const r = await graphGet(`${actId}/adimages`, {
          hashes: JSON.stringify([oss.link_data.image_hash]),
          fields: "hash,url",
        });
        url = r.data?.[0]?.url || null;
      } catch {
        // Fall through with no URL.
      }
    }
    return { feed: { kind: "image", url, poster: null }, vertical: null };
  }
  return { feed: null, vertical: null };
}

// ---- Scaling a proven ad on its existing post ----
// Testing happens in ABO ad sets; a winner is re-run in a CBO ad set as a new
// ad that points at the SAME page post (object_story_id = the source creative's
// effective_object_story_id), so the likes and comments it earned carry over.
// This is the API form of Ads Manager's "use existing post" — NOT /copies,
// whose docs only promise "an identical ad creative", i.e. possibly a new post.

/**
 * Read what the dialog needs about a live ad: where it sits, and the post it
 * runs on. `partnershipSponsorId` is filled in by the route from our records —
 * Meta does not echo branded-content fields back on a creative read.
 */
export async function getPromotableAd(adId: string): Promise<PromotableAd> {
  const ad = await graphGet(adId, {
    fields:
      "id,name,adset_id,adset{name},campaign_id,campaign{name}," +
      "creative{id,effective_object_story_id,effective_instagram_media_id," +
      "instagram_user_id,object_story_spec,asset_feed_spec{ad_formats,link_urls},object_story_id," +
      "link_url,url_tags,call_to_action,source_instagram_media_id," +
      "instagram_branded_content,facebook_branded_content}",
  });
  const creative = ad.creative || {};
  const postId: string | null = creative.effective_object_story_id || null;
  const oss = creative.object_story_spec || {};
  const creativeKind: PromotableAd["creativeKind"] = creative.asset_feed_spec
    ? "customised"
    : oss.video_data || oss.link_data || oss.photo_data
      ? "post"
      : "existing-post";
  // Post ids are "<pageId>_<postId>"; the prefix is the owning page.
  const pageId: string | null =
    creative.object_story_spec?.page_id || (postId ? postId.split("_")[0] : null) || null;
  // The link can only be swapped where the creative spells it out itself; an
  // existing-post ad's link belongs to the post and can't be overridden.
  const canChangeLanding = !!(
    creative.asset_feed_spec?.link_urls?.length ||
    oss.link_data?.link ||
    oss.video_data?.call_to_action?.value?.link ||
    (creative.source_instagram_media_id && creative.call_to_action?.value?.link)
  );
  const landingUrl = creativeLink(creative) || (await postLink(postId));

  return {
    adId: String(ad.id),
    adName: ad.name || "",
    adsetId: String(ad.adset_id || ""),
    adsetName: ad.adset?.name || null,
    campaignId: String(ad.campaign_id || ""),
    campaignName: ad.campaign?.name || null,
    creativeId: String(creative.id || ""),
    postId,
    instagramMediaId: creative.effective_instagram_media_id || null,
    pageId,
    instagramUserId:
      creative.instagram_user_id || creative.object_story_spec?.instagram_user_id || null,
    // Meta reports the tag on some partnership ads (those built in Ads Manager
    // on a creator's post) and not others; the route fills the gaps.
    partnershipSponsorId: creative.instagram_branded_content?.sponsor_id
      ? String(creative.instagram_branded_content.sponsor_id)
      : null,
    partnershipSponsorPageId: creative.facebook_branded_content?.sponsor_page_id
      ? String(creative.facebook_branded_content.sponsor_page_id)
      : null,
    partnershipUnresolved: false,
    creativeKind,
    keepsEngagement: creativeKind !== "customised" && !!postId,
    landingUrl,
    urlTags: creative.url_tags || null,
    canChangeLanding,
    relinkKeepsPost: !creative.asset_feed_spec && !!creative.source_instagram_media_id,
  };
}

/** Enhancement features switched off on every rebuilt creative. */
const ENHANCEMENT_FEATURES = ["adapt_to_placement", "description_automation", "inline_comment"];

/**
 * Creative params for a twin of `creative` that sends people to `newUrl`.
 * Everything else is carried over as Meta reports it. Meta fixes a post's link
 * when the post is made, so this is always a NEW post: engagement starts over.
 */
function rebuiltCreativeParams(creative: any, toUrl: string | null): Record<string, any> {
  const oldUrl = creativeLink(creative);
  // With no new page asked for, every link is written back as it was.
  const newUrl = toUrl || oldUrl || "";
  const swap = (link: unknown) => (toUrl && (!link || link === oldUrl) ? toUrl : link);
  const oss = JSON.parse(JSON.stringify(creative.object_story_spec || {}));
  const params: Record<string, any> = {};

  if (creative.asset_feed_spec) {
    const afs = JSON.parse(JSON.stringify(creative.asset_feed_spec));
    const links: any[] = afs.link_urls || [];
    if (toUrl && !links.length) throw new MetaApiError("This ad's creative has no link to change", null);
    const hit = links.some((l) => l.website_url === oldUrl);
    links.forEach((l, i) => {
      if (toUrl && (hit ? l.website_url === oldUrl : i === 0)) {
        l.website_url = newUrl;
        // A display link written for the old page would now mislead.
        delete l.display_url;
      }
    });
    // Meta reports both forms of a thumbnail but accepts only one back.
    for (const v of afs.videos || []) {
      if (v.thumbnail_hash) delete v.thumbnail_url;
    }
    for (const img of afs.images || []) {
      delete img.url;
    }
    params.asset_feed_spec = afs;
    params.object_story_spec = oss;
  } else if (oss.video_data?.call_to_action?.value?.link) {
    oss.video_data.call_to_action.value.link = newUrl;
    if (oss.video_data.image_hash) delete oss.video_data.image_url;
    params.object_story_spec = oss;
  } else if (oss.link_data?.link) {
    const ld = oss.link_data;
    ld.link = newUrl;
    if (ld.call_to_action?.value?.link) ld.call_to_action.value.link = swap(ld.call_to_action.value.link);
    if (ld.image_hash) delete ld.picture;
    for (const child of ld.child_attachments || []) {
      child.link = swap(child.link);
      if (child.call_to_action?.value?.link) {
        child.call_to_action.value.link = swap(child.call_to_action.value.link);
      }
      if (child.image_hash) delete child.picture;
    }
    params.object_story_spec = oss;
  } else if (creative.source_instagram_media_id && creative.call_to_action?.value) {
    // Built on an Instagram post: the link sits on the button, not the post,
    // so the new ad still runs on that same Instagram post.
    params.source_instagram_media_id = creative.source_instagram_media_id;
    if (creative.actor_id) params.object_id = creative.actor_id;
    if (creative.instagram_user_id) params.instagram_user_id = creative.instagram_user_id;
    params.call_to_action = {
      ...creative.call_to_action,
      value: { ...creative.call_to_action.value, link: newUrl },
    };
  } else {
    throw new MetaApiError(
      "This ad runs on an existing post, and a post's link can't be changed — build it as a new ad instead",
      null
    );
  }

  if (creative.url_tags) params.url_tags = creative.url_tags;
  // Creative enhancements are never wanted here: every feature the source had
  // (even switched on) and the usual ones are turned off. The bundled
  // "standard enhancements" switch is left out — Meta rejects it outright.
  const features: Record<string, { enroll_status: "OPT_OUT" }> = {};
  for (const key of [
    ...ENHANCEMENT_FEATURES,
    ...Object.keys(creative.degrees_of_freedom_spec?.creative_features_spec || {}),
  ]) {
    if (key !== "standard_enhancements") features[key] = { enroll_status: "OPT_OUT" };
  }
  params.degrees_of_freedom_spec = { creative_features_spec: features };
  return params;
}

/** A usable http(s) landing page, tidied; throws with a readable reason if not. */
function cleanLandingUrl(raw: string): string {
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new MetaApiError("That landing page isn't a full web address (https://…)", null);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new MetaApiError("The landing page must start with https://", null);
  }
  return value;
}

/**
 * The partnership tag for a new creative. What Meta reported on the source
 * wins — it is the exact pairing the original ran with; otherwise the sponsor
 * comes from our own records and its page is looked up.
 */
async function partnershipParams(
  source: PromotableAd,
  recordedSponsorId?: string | null
): Promise<Record<string, any>> {
  const sponsorId = source.partnershipSponsorId || recordedSponsorId || null;
  if (!sponsorId) return {};
  const params: Record<string, any> = { instagram_branded_content: { sponsor_id: sponsorId } };
  const sponsorPageId =
    source.partnershipSponsorPageId ||
    (source.instagramUserId ? await resolveSponsorPageId(source.instagramUserId, sponsorId) : null);
  if (sponsorPageId) params.facebook_branded_content = { sponsor_page_id: sponsorPageId };
  return params;
}

/**
 * Create a new ad in `adsetId` on the source ad's existing post. With
 * `validateOnly` nothing is created: the creative payload is validated, and
 * the ad payload is validated against the source creative instead.
 */
export async function promoteAdToAdset(
  input: PromoteAdRequest & { partnershipSponsorId?: string | null },
  opts: { validateOnly?: boolean } = {}
): Promise<PromoteAdResult> {
  const { actId } = getEnv();
  if (!input.adsetId) throw new MetaApiError("Pick a destination ad set", null);

  const source = await getPromotableAd(input.adId);
  const name = (input.name || source.adName).trim() || source.adName;

  // A different landing page means a new creative, whichever way the ad would
  // otherwise have been scaled — the link is part of the post.
  const landingUrl = input.landingUrl ? cleanLandingUrl(input.landingUrl) : null;
  const relink = !!landingUrl && landingUrl !== source.landingUrl;
  // A fresh copy is rebuilt the same way rather than through Meta's copy
  // endpoint, which carries creative enhancements over (and fails outright on
  // older ads that had the retired "standard enhancements" switch on).
  if (relink || input.mode === "copy") {
    const full = await graphGet(input.adId, {
      fields:
        "creative{object_story_spec,asset_feed_spec,url_tags,link_url,degrees_of_freedom_spec," +
        "call_to_action,source_instagram_media_id,actor_id,instagram_user_id}",
    });
    const creativeParams = rebuiltCreativeParams(full.creative || {}, relink ? landingUrl : null);
    creativeParams.name = `${name} — creative`;
    Object.assign(creativeParams, await partnershipParams(source, input.partnershipSponsorId));
    if (opts.validateOnly) creativeParams.execution_options = ["validate_only"];
    const created = await graphPost(`${actId}/adcreatives`, creativeParams);
    const newCreativeId = opts.validateOnly ? source.creativeId : String(created.id);

    const relinkedAd: Record<string, any> = {
      name,
      adset_id: input.adsetId,
      creative: { creative_id: newCreativeId },
      status: input.status === "ACTIVE" ? "ACTIVE" : "PAUSED",
    };
    if (opts.validateOnly) relinkedAd.execution_options = ["validate_only"];
    const made = await graphPost(`${actId}/ads`, relinkedAd);
    return { adId: opts.validateOnly ? "" : String(made.id), creativeId: newCreativeId, postId: "" };
  }

  if (!source.postId) {
    throw new MetaApiError(
      "This ad has no post to reuse — Meta returned no effective_object_story_id",
      null
    );
  }
  if (!source.keepsEngagement) {
    throw new MetaApiError(
      "This ad was built with separate feed and vertical creatives, so Meta can't re-run it on its post — scale it as a fresh copy instead",
      null
    );
  }

  // A partnership ad whose tag Meta reports is re-run on its own creative:
  // Meta refuses a rebuilt one ("can't use this combination… for your partner
  // identity"), and the original already holds the post and the tag.
  if (source.partnershipSponsorId) {
    const reuse: Record<string, any> = {
      name,
      adset_id: input.adsetId,
      creative: { creative_id: source.creativeId },
      status: input.status === "ACTIVE" ? "ACTIVE" : "PAUSED",
    };
    if (opts.validateOnly) reuse.execution_options = ["validate_only"];
    const reused = await graphPost(`${actId}/ads`, reuse);
    return {
      adId: opts.validateOnly ? "" : String(reused.id),
      creativeId: source.creativeId,
      postId: source.postId,
    };
  }

  const creativeParams: Record<string, any> = {
    name: `${name} — creative`,
    object_story_id: source.postId,
  };
  if (source.instagramUserId) creativeParams.instagram_user_id = source.instagramUserId;
  Object.assign(creativeParams, await partnershipParams(source, input.partnershipSponsorId));
  if (opts.validateOnly) creativeParams.execution_options = ["validate_only"];

  const creative = await graphPost(`${actId}/adcreatives`, creativeParams);
  const creativeId = opts.validateOnly ? source.creativeId : String(creative.id);

  const adParams: Record<string, any> = {
    name,
    adset_id: input.adsetId,
    creative: { creative_id: creativeId },
    status: input.status === "ACTIVE" ? "ACTIVE" : "PAUSED",
  };
  if (opts.validateOnly) adParams.execution_options = ["validate_only"];
  const ad = await graphPost(`${actId}/ads`, adParams);

  return {
    adId: opts.validateOnly ? "" : String(ad.id),
    creativeId,
    postId: source.postId,
  };
}

function buildCreativeParams(
  draft: PushDraftInput,
  assets: UploadedAsset[],
  sponsorPageId: string | null = null
): Record<string, any> {
  const feed = assets.find((a) => a.role === "feed");
  const vertical = assets.find((a) => a.role === "vertical");
  const cards = assets
    .filter((a) => a.role === "card")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (!feed && cards.length < 2) throw new MetaApiError("An ad needs a feed creative", null);

  const cta = {
    type: draft.copy.cta,
    value: { link: draft.copy.link },
  };

  const params: Record<string, any> = {
    name: `${draft.adName} — creative`,
    url_tags: draft.copy.urlTags || undefined,
    // Opt out of Advantage+ creative enhancements (per-feature since v22).
    // The bundled standard_enhancements switch must not be sent: Meta now
    // rejects it, which used to throw away this whole block on the retry.
    degrees_of_freedom_spec: {
      creative_features_spec: {
        adapt_to_placement: { enroll_status: "OPT_OUT" },
        description_automation: { enroll_status: "OPT_OUT" },
        inline_comment: { enroll_status: "OPT_OUT" },
      },
    },
  };

  if (draft.partnershipSponsorId) {
    params.instagram_branded_content = { sponsor_id: draft.partnershipSponsorId };
    if (sponsorPageId) {
      params.facebook_branded_content = { sponsor_page_id: sponsorPageId };
    }
  }

  const identity: Record<string, any> = { page_id: draft.pageId };
  if (draft.instagramUserId) identity.instagram_user_id = draft.instagramUserId;

  if (cards.length >= 2) {
    for (const c of cards) {
      if (c.kind === "video" && !c.thumbnailUrl) {
        throw new MetaApiError(
          "A video card is missing its poster frame — re-upload that card",
          null
        );
      }
    }

    if (cards.some((c) => c.verticalFileUrl)) {
      // Per-placement carousel: two card sets (1:1 for feeds, 9:16 for
      // stories/reels) via the undocumented asset_feed_spec.carousels +
      // carousel_label customization rules — the structure Ads Manager emits.
      if (!cards.every((c) => c.verticalFileUrl)) {
        throw new MetaApiError(
          "Every carousel card needs a 9:16 version (or remove them all)",
          null
        );
      }
      const allImages = cards.every((c) => c.kind === "image");
      const allVideos = cards.every((c) => c.kind === "video");
      if (!allImages && !allVideos) {
        throw new MetaApiError(
          "Per-placement carousels need every card to be the same media type",
          null
        );
      }

      const images: any[] = [];
      const videos: any[] = [];
      const linkUrls: any[] = [{ website_url: draft.copy.link }];
      const titles: any[] = draft.copy.headline ? [{ text: draft.copy.headline }] : [];
      const feedChildren: any[] = [];
      const vertChildren: any[] = [];

      cards.forEach((c, i) => {
        const feedLabel = { name: `card${i}_feed` };
        const vertLabel = { name: `card${i}_vert` };
        if (allImages) {
          images.push({ hash: c.imageHash, adlabels: [feedLabel] });
          images.push({ hash: c.verticalImageHash, adlabels: [vertLabel] });
        } else {
          videos.push({
            video_id: c.videoId,
            thumbnail_url: c.thumbnailUrl || undefined,
            adlabels: [feedLabel],
          });
          videos.push({
            video_id: c.verticalVideoId,
            thumbnail_url: c.verticalThumbnailUrl || c.thumbnailUrl || undefined,
            adlabels: [vertLabel],
          });
        }

        let linkLabel: { name: string } | undefined;
        if (c.cardLink) {
          linkLabel = { name: `card${i}_link` };
          linkUrls.push({ website_url: c.cardLink, adlabels: [linkLabel] });
        }
        let titleLabel: { name: string } | undefined;
        if (c.cardHeadline) {
          titleLabel = { name: `card${i}_title` };
          titles.push({ text: c.cardHeadline, adlabels: [titleLabel] });
        }
        const child = (mediaLabel: { name: string }) => ({
          ...(allImages ? { image_label: mediaLabel } : { video_label: mediaLabel }),
          ...(linkLabel ? { link_url_label: linkLabel } : {}),
          ...(titleLabel ? { title_label: titleLabel } : {}),
        });
        feedChildren.push(child(feedLabel));
        vertChildren.push(child(vertLabel));
      });

      const feedCarouselLabel = { name: "carousel_feed" };
      const vertCarouselLabel = { name: "carousel_vertical" };
      const shareFlags = {
        multi_share_optimized: draft.copy.multiShareOptimized === true,
        multi_share_end_card: false,
      };

      params.object_story_spec = identity;
      params.asset_feed_spec = {
        ad_formats: [allImages ? "CAROUSEL_IMAGE" : "CAROUSEL_VIDEO"],
        optimization_type: "PLACEMENT",
        bodies: [{ text: draft.copy.primaryText }],
        titles: titles.length ? titles : undefined,
        descriptions: draft.copy.description ? [{ text: draft.copy.description }] : undefined,
        link_urls: linkUrls,
        call_to_action_types: [draft.copy.cta],
        ...(allImages ? { images } : { videos }),
        carousels: [
          { adlabels: [feedCarouselLabel], child_attachments: feedChildren, ...shareFlags },
          { adlabels: [vertCarouselLabel], child_attachments: vertChildren, ...shareFlags },
        ],
        asset_customization_rules: [
          {
            customization_spec: {
              publisher_platforms: ["facebook", "instagram"],
              facebook_positions: ["feed", "marketplace", "video_feeds", "search"],
              instagram_positions: ["stream", "explore", "explore_home", "profile_feed"],
            },
            carousel_label: feedCarouselLabel,
            priority: 1,
          },
          {
            customization_spec: {
              publisher_platforms: ["facebook", "instagram"],
              facebook_positions: ["story", "facebook_reels"],
              instagram_positions: ["story", "reels"],
            },
            carousel_label: vertCarouselLabel,
            priority: 2,
          },
        ],
      };
      return params;
    }

    // Plain carousel — one set of square cards for every placement, no
    // asset_feed_spec; carousels use link_data directly.
    params.object_story_spec = {
      ...identity,
      link_data: {
        message: draft.copy.primaryText,
        link: draft.copy.link,
        name: draft.copy.headline || undefined,
        description: draft.copy.description || undefined,
        call_to_action: cta,
        // Preserve the authored card order unless the submitter opted into
        // Meta's reordering; never append the auto brand end-card.
        multi_share_optimized: draft.copy.multiShareOptimized === true,
        multi_share_end_card: false,
        child_attachments: cards.map((c) => ({
          link: c.cardLink || draft.copy.link,
          name: c.cardHeadline || undefined,
          ...(c.kind === "image"
            ? { image_hash: c.imageHash }
            : { video_id: c.videoId, picture: c.thumbnailUrl }),
        })),
      },
    };
    return params;
  }

  if (!feed) throw new MetaApiError("An ad needs a feed creative", null);

  if (!vertical) {
    // Single asset — plain object_story_spec.
    if (feed.kind === "image") {
      params.object_story_spec = {
        ...identity,
        link_data: {
          message: draft.copy.primaryText,
          link: draft.copy.link,
          name: draft.copy.headline || undefined,
          description: draft.copy.description || undefined,
          image_hash: feed.imageHash,
          call_to_action: cta,
        },
      };
    } else {
      params.object_story_spec = {
        ...identity,
        video_data: {
          video_id: feed.videoId,
          image_url: feed.thumbnailUrl || undefined,
          message: draft.copy.primaryText,
          title: draft.copy.headline || undefined,
          link_description: draft.copy.description || undefined,
          call_to_action: cta,
        },
      };
    }
    return params;
  }

  // Two assets — placement asset customization via asset_feed_spec.
  const feedLabel = { name: "feed_asset" };
  const verticalLabel = { name: "vertical_asset" };
  const feedSpec: Record<string, any> = {
    ad_formats: [feed.kind === "image" ? "SINGLE_IMAGE" : "SINGLE_VIDEO"],
    optimization_type: "PLACEMENT",
    bodies: [{ text: draft.copy.primaryText }],
    titles: draft.copy.headline ? [{ text: draft.copy.headline }] : undefined,
    descriptions: draft.copy.description ? [{ text: draft.copy.description }] : undefined,
    link_urls: [{ website_url: draft.copy.link }],
    call_to_action_types: [draft.copy.cta],
    asset_customization_rules: [
      {
        customization_spec: {
          publisher_platforms: ["facebook", "instagram"],
          facebook_positions: ["feed", "marketplace", "video_feeds", "search"],
          instagram_positions: ["stream", "explore", "explore_home", "profile_feed"],
        },
        [feed.kind === "image" ? "image_label" : "video_label"]: feedLabel,
        priority: 1,
      },
      {
        customization_spec: {
          publisher_platforms: ["facebook", "instagram"],
          facebook_positions: ["story", "facebook_reels"],
          instagram_positions: ["story", "reels"],
        },
        [vertical.kind === "image" ? "image_label" : "video_label"]: verticalLabel,
        priority: 2,
      },
    ],
  };

  if (feed.kind === "image") {
    feedSpec.images = [
      { hash: feed.imageHash, adlabels: [feedLabel] },
      { hash: vertical.imageHash, adlabels: [verticalLabel] },
    ];
  } else {
    feedSpec.videos = [
      {
        video_id: feed.videoId,
        thumbnail_url: feed.thumbnailUrl || undefined,
        adlabels: [feedLabel],
      },
      {
        video_id: vertical.videoId,
        thumbnail_url: vertical.thumbnailUrl || undefined,
        adlabels: [verticalLabel],
      },
    ];
  }

  params.object_story_spec = identity;
  params.asset_feed_spec = feedSpec;
  return params;
}
