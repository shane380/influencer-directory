import { NextRequest, NextResponse } from "next/server";
import { getAdsUser } from "@/lib/ads-guard";
import { getAdminClient } from "@/lib/admin-auth";
import { fetchAllRows } from "@/lib/partnerships/paginate";

export const maxDuration = 30;

// GET /api/ads/campaigns
//   Every campaign the sync has ever stored an ad for, with ad counts. The
//   performance payload only names campaigns that delivered in the selected
//   range, so a campaign that has been switched off is otherwise unreachable.
//
// GET /api/ads/campaigns?name=<campaign name>
//   The first and last day that campaign recorded spend, so the page can move
//   its date range to when the campaign actually ran.
//
// Both read the synced tables only; no Meta API calls.

const CHUNK = 300;

export async function GET(request: NextRequest) {
  const user = await getAdsUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const db = getAdminClient();
  const name = request.nextUrl.searchParams.get("name");

  if (!name) {
    const rows = await fetchAllRows((from, to) =>
      (db.from("meta_ads") as any)
        .select("ad_id, campaign_name, partnership")
        .not("campaign_name", "is", null)
        .order("ad_id", { ascending: true })
        .range(from, to),
    );
    const byName = new Map<string, { name: string; ads: number; partnership_ads: number }>();
    for (const r of (rows as any[]) || []) {
      const key = String(r.campaign_name);
      const c = byName.get(key) || { name: key, ads: 0, partnership_ads: 0 };
      c.ads += 1;
      if (r.partnership) c.partnership_ads += 1;
      byName.set(key, c);
    }
    const campaigns = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ campaigns });
  }

  const { data: adRows, error } = await (db.from("meta_ads") as any)
    .select("ad_id")
    .eq("campaign_name", name)
    .limit(5000);
  if (error) {
    return NextResponse.json({ error: "Couldn't read that campaign" }, { status: 500 });
  }
  const adIds = ((adRows as any[]) || []).map((r) => String(r.ad_id));

  // Earliest and latest spending day across the campaign's ads. Chunked for
  // the same reason the performance route chunks: a long `in` list overruns
  // PostgREST's URL limit.
  let first: string | null = null;
  let last: string | null = null;
  for (let i = 0; i < adIds.length; i += CHUNK) {
    const ids = adIds.slice(i, i + CHUNK);
    const edge = (ascending: boolean) =>
      (db.from("meta_ad_daily") as any)
        .select("date")
        .in("ad_id", ids)
        .gt("spend", 0)
        .order("date", { ascending })
        .limit(1)
        .maybeSingle();
    const [lo, hi] = await Promise.all([edge(true), edge(false)]);
    const loDay = lo.data?.date ? String(lo.data.date).slice(0, 10) : null;
    const hiDay = hi.data?.date ? String(hi.data.date).slice(0, 10) : null;
    if (loDay && (!first || loDay < first)) first = loDay;
    if (hiDay && (!last || hiDay > last)) last = hiDay;
  }

  return NextResponse.json({ name, ads: adIds.length, first, last });
}
