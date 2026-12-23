import { getWorkspace } from "@/lib/workspace";
import { ContactsView } from "./contacts-view";
import { CONTACT_COLUMNS, CONTACTS_PER_PAGE, type ContactWithTags } from "./shared";

export default async function ContactsPage() {
  const { workspace, supabase } = await getWorkspace();

  const [contactsRes, tagsRes] = await Promise.all([
    supabase
      .from("contacts")
      .select(CONTACT_COLUMNS, { count: "exact" })
      .eq("workspace_id", workspace.id)
      .order("last_interaction_at", { ascending: false, nullsFirst: false })
      .order("id")
      .limit(CONTACTS_PER_PAGE),
    supabase
      .from("tags")
      .select("*")
      .eq("workspace_id", workspace.id)
      .order("name"),
  ]);

  return (
    <ContactsView
      key={workspace.id}
      firstPage={{
        contacts: (contactsRes.data ?? []) as unknown as ContactWithTags[],
        total: contactsRes.count ?? 0,
      }}
      tags={tagsRes.data ?? []}
      workspaceId={workspace.id}
    />
  );
}
