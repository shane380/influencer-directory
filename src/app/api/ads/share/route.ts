import { randomBytes, randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/admin-auth";
import { getAdsUser } from "@/lib/ads-guard";
import {
  SHARE_MAX_ITEMS,
  cleanShareItem,
  type ShareBatch,
  type ShareItem,
} from "@/lib/ad-share";

function rowToBatch(row: any): ShareBatch {
  return {
    id: row.id,
    token: row.token,
    title: row.title,
    brandName: row.brand_name,
    items: Array.isArray(row.items) ? row.items : [],
    decisions: row.decisions && typeof row.decisions === "object" ? row.decisions : {},
    respondedAt: row.responded_at,
    createdByName: row.creator_profile?.display_name || "Unknown",
    createdAt: row.created_at,
  };
}

/** Recent creator-approval links: admins see everyone's, others their own. */
export async function GET() {
  const user = await getAdsUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = getAdminClient();
  let query = (supabase.from("ad_share_batches") as any)
    .select("*, creator_profile:profiles!ad_share_batches_created_by_fkey(display_name)")
    .order("created_at", { ascending: false })
    .limit(10);
  if (!user.isAdmin) query = query.eq("created_by", user.userId);

  const { data, error } = await query;
  if (error) {
    console.error("[ads/share] query failed:", error.message);
    return NextResponse.json({ error: "Could not load approval links" }, { status: 500 });
  }
  return NextResponse.json({ batches: (data || []).map(rowToBatch) });
}

/**
 * Snapshot a batch into a link the creator can open without logging in.
 * Nothing is sent to Meta. Body: { title, brandName, items: ShareItemInput[] }
 */
export async function POST(request: Request) {
  const user = await getAdsUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const title = typeof body?.title === "string" ? body.title.trim().slice(0, 120) : "";
  if (!title) return NextResponse.json({ error: "Say who the link is for" }, { status: 400 });
  if (!Array.isArray(body?.items) || body.items.length === 0) {
    return NextResponse.json({ error: "There are no ads to share yet" }, { status: 400 });
  }
  if (body.items.length > SHARE_MAX_ITEMS) {
    return NextResponse.json(
      { error: `A link can hold at most ${SHARE_MAX_ITEMS} ads` },
      { status: 400 }
    );
  }

  const items: ShareItem[] = [];
  for (const raw of body.items) {
    const clean = cleanShareItem(raw);
    if (clean) items.push({ id: randomUUID(), ...clean });
  }
  if (!items.length) {
    return NextResponse.json({ error: "None of the ads have media uploaded" }, { status: 400 });
  }

  const supabase = getAdminClient();
  const { data, error } = await (supabase.from("ad_share_batches") as any)
    .insert({
      token: randomBytes(24).toString("base64url"),
      title,
      brand_name:
        typeof body.brandName === "string" ? body.brandName.trim().slice(0, 120) || null : null,
      items,
      created_by: user.userId,
    })
    .select("*, creator_profile:profiles!ad_share_batches_created_by_fkey(display_name)")
    .single();
  if (error || !data) {
    console.error("[ads/share] insert failed:", error?.message);
    return NextResponse.json({ error: "Could not create the link" }, { status: 500 });
  }

  return NextResponse.json({ batch: rowToBatch(data) });
}
