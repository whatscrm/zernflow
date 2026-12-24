import { getWorkspace } from "@/lib/workspace";
import { TeamView } from "@/components/settings/team-view";
import { loadTeamMembers } from "@/lib/team-members";

export default async function TeamPage() {
  const { workspace, user, role, supabase } = await getWorkspace();

  const memberDetails = await loadTeamMembers(workspace.id);

  // Fetch pending invites
  const { data: pendingInvites } = await supabase
    .from("workspace_invites")
    .select("*")
    .eq("workspace_id", workspace.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  return (
    <TeamView
      workspaceId={workspace.id}
      workspaceName={workspace.name}
      currentUserId={user.id}
      currentUserRole={role}
      members={memberDetails}
      pendingInvites={pendingInvites ?? []}
    />
  );
}
