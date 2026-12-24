"use server";

import { revalidatePath } from "next/cache";
import { reportPreference } from "@/lib/crm";
import { createServiceClient } from "@/lib/supabase/server";
import { getWorkspace } from "@/lib/workspace";
import {
  eachContactPage,
  matchesSegment,
  segmentProblem,
  type SegmentFilter,
} from "@/lib/segments";
import { CONTACT_COLUMNS, CONTACTS_PER_PAGE, type ContactWithTags } from "./shared";

const ID_PAGE = 1000;

/** Contacts matching a segment, optionally narrowed by search text and tag. */
export async function findSegmentContacts(request: {
  filter: SegmentFilter;
  search?: string;
  tagId?: string | null;
  offset?: number;
}): Promise<{ contacts: ContactWithTags[]; total: number } | { error: string }> {
  const { workspace, supabase } = await getWorkspace();
  const problem = segmentProblem(request.filter);
  if (problem) return { error: problem };
  const offset = Math.max(0, Math.floor(Number(request.offset) || 0));

  try {
    // Commas, brackets and quotes would end the filter and start another one.
    const search = String(request.search ?? "").replace(/[,()"\\%*]/g, " ").trim();
    let found: Set<string> | null = null;
    if (search) {
      found = new Set();
      for (let from = 0; ; from += ID_PAGE) {
        const { data, error } = await supabase
          .from("contacts")
          .select("id")
          .eq("workspace_id", workspace.id)
          .or(`display_name.ilike.%${search}%,email.ilike.%${search}%`)
          .order("id")
          .range(from, from + ID_PAGE - 1);
        if (error) throw new Error(error.message);
        for (const { id } of data) found.add(id);
        if (data.length < ID_PAGE) break;
      }
    }

    const matches: Array<{ id: string; at: number }> = [];
    for await (const page of eachContactPage(supabase, workspace.id)) {
      for (const contact of page) {
        if (found && !found.has(contact.id)) continue;
        if (request.tagId && !contact.tags.some((t) => t.id === request.tagId)) continue;
        if (!matchesSegment(contact, request.filter)) continue;
        const at = contact.lastInteractionAt ? Date.parse(contact.lastInteractionAt) : 0;
        matches.push({ id: contact.id, at });
      }
    }
    // The same order as the unfiltered list
    matches.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    const ids = matches.slice(offset, offset + CONTACTS_PER_PAGE).map((m) => m.id);
    if (ids.length === 0) return { contacts: [], total: matches.length };

    const { data, error } = await supabase
      .from("contacts")
      .select(CONTACT_COLUMNS)
      .in("id", ids);
    if (error) throw new Error(error.message);
    const byId = new Map((data as unknown as ContactWithTags[]).map((c) => [c.id, c]));
    return { contacts: ids.flatMap((id) => byId.get(id) ?? []), total: matches.length };
  } catch (err) {
    console.error("Failed to apply segment:", err);
    return { error: "The segment could not be applied. Try again." };
  }
}

export async function setContactSubscribed(contactId: string, subscribed: boolean) {
  const { workspace, supabase } = await getWorkspace();
  const { data, error } = await supabase
    .from("contacts")
    .update({ is_subscribed: subscribed })
    .eq("id", contactId)
    .eq("workspace_id", workspace.id)
    .select("id");
  if (error) return { error: error.message };
  if (!data.length) return { error: "Contact not found" };
  await reportPreference(await createServiceClient(), {
    workspaceId: workspace.id,
    contactId,
    optedOut: !subscribed,
  });

  revalidatePath(`/dashboard/contacts/${contactId}`);
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}
