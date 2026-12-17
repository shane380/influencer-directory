import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/admin-auth";
import {
  SHARE_FEEDBACK_MAX,
  type PublicShareBatch,
  type ShareDecisions,
  type ShareItem,
} from "@/lib/ad-share";

// Public tokenized endpoint for the creator's ad-approval page
// (middleware-whitelisted under /api/ad-review/). The response is
// ALLOWLIST-BUILT: no internal ad names, targeting, links or team details.
// Unknown tokens get a uniform 404.

const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

async function loadBatch(token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const { data } = await (getAdminClient().from("ad_share_batches") as any)
    .select("id, title, brand_name, items, decisions, responded_at")
    .eq("token", token)
    .maybeSingle();
  return data || null;
}

function toPublic(row: any): PublicShareBatch {
  const items: ShareItem[] = Array.isArray(row.items) ? row.items : [];
  return {
    title: row.title,
    brandName: row.brand_name,
    items: items.map((i) => ({
      id: i.id,
      partnership: !!i.partnership,
      sponsorLabel: i.sponsorLabel || null,
      format: i.format,
      assets: i.assets || [],
      copy: {
        primaryText: i.copy?.primaryText || "",
        headline: i.copy?.headline || "",
        description: i.copy?.description || "",
        cta: i.copy?.cta || "",
      },
    })),
    decisions: row.decisions && typeof row.decisions === "object" ? row.decisions : {},
    respondedAt: row.responded_at,
  };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const row = await loadBatch(token);
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(toPublic(row));
}

/**
 * Save the creator's reply. Body: { decisions: { <item id>: { decision, feedback } } }
 * Every ad in the batch gets a decision — anything not marked declined counts
 * as approved — and a later reply replaces the earlier one.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const row = await loadBatch(token);
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = await request.json().catch(() => null);
  const incoming =
    body?.decisions && typeof body.decisions === "object" && !Array.isArray(body.decisions)
      ? body.decisions
      : {};

  const items: ShareItem[] = Array.isArray(row.items) ? row.items : [];
  const decisions: ShareDecisions = {};
  for (const item of items) {
    const d = incoming[item.id];
    const declined = d?.decision === "declined";
    const feedback =
      declined && typeof d.feedback === "string"
        ? d.feedback.trim().slice(0, SHARE_FEEDBACK_MAX)
        : "";
    decisions[item.id] = {
      decision: declined ? "declined" : "approved",
      feedback: feedback || null,
    };
  }

  const respondedAt = new Date().toISOString();
  const { error } = await (getAdminClient().from("ad_share_batches") as any)
    .update({ decisions, responded_at: respondedAt })
    .eq("id", row.id);
  if (error) {
    console.error("[ad-review] save failed:", error.message);
    return NextResponse.json({ error: "Could not save your choices" }, { status: 500 });
  }

  return NextResponse.json({ ok: true, decisions, respondedAt });
}
