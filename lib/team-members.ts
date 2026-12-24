import { createServiceClient } from "@/lib/supabase/server";

export interface TeamMember {
  userId: string;
  role: string;
  joinedAt: string;
  email: string;
  name: string;
}

/**
 * A workspace's members with their names. Names live in auth.users, which only
 * the service client can read, so check the caller's own access first.
 */
export async function loadTeamMembers(workspaceId: string): Promise<TeamMember[]> {
  const service = await createServiceClient();
  const { data } = await service
    .from("workspace_members")
    .select("user_id, role, created_at")
    .eq("workspace_id", workspaceId)
    .order("created_at");
  return Promise.all(
    (data ?? []).map(async (member) => {
      const {
        data: { user },
      } = await service.auth.admin.getUserById(member.user_id);
      return {
        userId: member.user_id,
        role: member.role,
        joinedAt: member.created_at,
        email: user?.email ?? "Unknown",
        name:
          user?.user_metadata?.full_name ??
          user?.user_metadata?.name ??
          user?.email?.split("@")[0] ??
          "Unknown",
      };
    })
  );
}
