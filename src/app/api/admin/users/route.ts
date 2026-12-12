import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin, getAdminClient } from "@/lib/admin-auth";

function isBanned(bannedUntil: string | null | undefined) {
  if (!bannedUntil) return false;
  const until = new Date(bannedUntil).getTime();
  return !Number.isNaN(until) && until > Date.now();
}

// GET: Fetch all users (admin + partner) with last sign-in
export async function GET() {
  const admin = await verifyAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });

  const adminClient = getAdminClient();

  // Fetch admin/employee profiles
  const { data: profiles } = await adminClient.from("profiles").select("*").order("created_at", { ascending: false });

  // Fetch auth users for last_sign_in_at
  const { data: authData } = await adminClient.auth.admin.listUsers({ perPage: 200 });
  const authUsers = authData?.users || [];
  const authMap = new Map(authUsers.map(u => [u.id, u]));

  const enrichedProfiles = (profiles || [])
    .map((p: any) => {
      const authUser = authMap.get(p.id);
      return {
        ...p,
        last_sign_in: authUser?.last_sign_in_at || null,
        role_meta: authUser?.user_metadata?.role || null,
        suspended: isBanned((authUser as any)?.banned_until),
      };
    })
    .filter((p: any) => p.role_meta !== "creator");

  // Fetch partner/creator users
  const { data: creators } = await adminClient
    .from("creators")
    .select("id, creator_name, email, user_id, status, onboarded_at, last_active_at, login_count")
    .order("onboarded_at", { ascending: false });

  const enrichedCreators = (creators || []).map((c: any) => {
    return {
      ...c,
      last_sign_in: c.last_active_at || null,
      sign_in_count: c.login_count || null,
    };
  });

  return NextResponse.json({ profiles: enrichedProfiles, creators: enrichedCreators });
}

// DELETE: Remove a user
export async function DELETE(request: NextRequest) {
  const admin = await verifyAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });

  const { userId, type } = await request.json();
  if (!userId) return NextResponse.json({ error: "userId required" }, { status: 400 });

  // Prevent self-deletion
  if (userId === admin.id) {
    return NextResponse.json({ error: "Cannot delete your own account" }, { status: 400 });
  }

  const adminClient = getAdminClient();

  if (type === "creator") {
    // Delete creator record, then auth user
    const { data: creator } = await adminClient.from("creators").select("user_id").eq("id", userId).single();
    if (creator?.user_id) {
      await adminClient.from("creators").delete().eq("id", userId);
      await adminClient.auth.admin.deleteUser(creator.user_id);
    }
  } else {
    // Delete profile, then auth user
    const { error: profileError } = await adminClient.from("profiles").delete().eq("id", userId);
    if (profileError) {
      // 23503 = other records (influencers, deals, contracts...) still point at this user
      const blocked = profileError.code === "23503";
      return NextResponse.json(
        {
          error: blocked
            ? "This user still owns records (influencers, deals, contracts), so the account can't be deleted until those are reassigned."
            : profileError.message,
        },
        { status: blocked ? 409 : 500 }
      );
    }
    const { error: authError } = await adminClient.auth.admin.deleteUser(userId);
    if (authError) return NextResponse.json({ error: authError.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}

// PATCH: Update a user's role
export async function PATCH(request: NextRequest) {
  // Only admins (not managers) can change roles
  const admin = await verifyAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });

  const adminClient = getAdminClient();

  const body = await request.json();

  // Suspend / reactivate: blocks or restores sign-in, keeps the account and its history
  if (body.action === "suspend" || body.action === "reactivate") {
    const targetId = body.userId;
    if (!targetId) return NextResponse.json({ error: "userId required" }, { status: 400 });
    if (targetId === admin.id) {
      return NextResponse.json({ error: "Cannot suspend your own account" }, { status: 400 });
    }
    const { data: target } = await adminClient.from("profiles").select("is_admin").eq("id", targetId).single();
    if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });
    if (target.is_admin) {
      return NextResponse.json({ error: "Admins cannot be suspended" }, { status: 400 });
    }
    const suspend = body.action === "suspend";
    const { error: banError } = await adminClient.auth.admin.updateUserById(targetId, {
      ban_duration: suspend ? "876000h" : "none",
    });
    if (banError) return NextResponse.json({ error: banError.message }, { status: 500 });
    if (suspend) {
      // A suspended user should not keep elevated access if later reactivated
      await adminClient.from("profiles").update({ is_manager: false }).eq("id", targetId);
    }
    return NextResponse.json({ success: true });
  }

  // Verify the caller is specifically an admin (not just a manager)
  const { data: callerProfile } = await adminClient.from("profiles").select("is_admin").eq("id", admin.id).single();
  if (!callerProfile?.is_admin) {
    return NextResponse.json({ error: "Only admins can change roles" }, { status: 403 });
  }

  const { userId, role } = body;
  if (!userId || !role) return NextResponse.json({ error: "userId and role required" }, { status: 400 });

  if (!["admin", "manager", "member"].includes(role)) {
    return NextResponse.json({ error: "Invalid role" }, { status: 400 });
  }

  // Prevent changing your own role
  if (userId === admin.id) {
    return NextResponse.json({ error: "Cannot change your own role" }, { status: 400 });
  }

  const updateData = {
    is_admin: role === "admin",
    is_manager: role === "manager",
  };

  const { error } = await adminClient.from("profiles").update(updateData).eq("id", userId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
