import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/admin-auth";
import { getAdsUser } from "@/lib/ads-guard";

/** Delete an approval link (its creator or an admin). The link stops working. */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAdsUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const supabase = getAdminClient();

  const { data: row } = await (supabase.from("ad_share_batches") as any)
    .select("id, created_by")
    .eq("id", id)
    .maybeSingle();
  if (!row) return NextResponse.json({ error: "Link not found" }, { status: 404 });
  if (row.created_by !== user.userId && !user.isAdmin) {
    return NextResponse.json({ error: "Not your link" }, { status: 403 });
  }

  const { error } = await (supabase.from("ad_share_batches") as any).delete().eq("id", id);
  if (error) {
    console.error("[ads/share] delete failed:", error.message);
    return NextResponse.json({ error: "Could not delete the link" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
