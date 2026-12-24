import { getWorkspace } from "@/lib/workspace";
import { loadTeamMembers } from "@/lib/team-members";
import { PAGE_SIZE, type Conversation, type SavedReply } from "@/components/inbox/shared";
import { InboxView } from "./inbox-view";

function savedReplies(value: unknown): SavedReply[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((r) =>
    typeof r?.text === "string" && r.text.trim()
      ? [{ title: String(r.title || r.text.slice(0, 40)), text: r.text }]
      : []
  );
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ conversation?: string | string[] }>;
}) {
  const { conversation: requested } = await searchParams;
  const { workspace, supabase, user } = await getWorkspace();

  // The first page matches the inbox's default filter (open conversations).
  const [page, anyConversation, linked, members] = await Promise.all([
    supabase
      .from("conversations")
      .select("*, contacts(*)")
      .eq("workspace_id", workspace.id)
      .eq("status", "open")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id")
      .limit(PAGE_SIZE),
    supabase.from("conversations").select("id").eq("workspace_id", workspace.id).limit(1),
    typeof requested === "string"
      ? supabase
          .from("conversations")
          .select("*, contacts(*)")
          .eq("workspace_id", workspace.id)
          .eq("id", requested)
          .maybeSingle()
      : null,
    loadTeamMembers(workspace.id),
  ]);

  return (
    <InboxView
      key={`${workspace.id}:${linked?.data?.id ?? ""}`}
      firstPage={(page.data ?? []) as Conversation[]}
      linkedConversation={(linked?.data as Conversation | null | undefined) ?? null}
      hasConversations={(anyConversation.data?.length ?? 0) > 0}
      workspaceId={workspace.id}
      userId={user.id}
      team={members.map((m) => ({ id: m.userId, name: m.name }))}
      savedReplies={savedReplies(workspace.saved_replies)}
    />
  );
}
