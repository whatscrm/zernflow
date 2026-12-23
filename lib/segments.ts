/** Contact segments, evaluated the same way for broadcasts and the Contacts page. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";

export interface SegmentRule {
  field: string;
  operator: string;
  value: string;
}

export interface SegmentFilter {
  combinator: "and" | "or";
  groups: Array<{ combinator: "and" | "or"; rules: SegmentRule[] }>;
}

export interface SegmentContact {
  id: string;
  isSubscribed: boolean;
  lastInteractionAt: string | null;
  tags: Array<{ id: string; name: string }>;
  customFields: Record<string, string>;
  channels: Array<{ id: string; platform: string }>;
  conversations: Array<{
    channelId: string;
    lateConversationId: string | null;
    lastInboundAt: string | null;
  }>;
}

/** What is missing from a filter, or null when it is complete. */
export function segmentProblem(filter: SegmentFilter | null | undefined): string | null {
  for (const group of filter?.groups ?? []) {
    for (const rule of group.rules) {
      const value =
        rule.field === "custom_field" ? splitCustomField(rule.value).slug : rule.value?.trim();
      if (!value) return "Fill in every audience rule, or remove the empty ones.";
      if (rule.field === "last_interaction" && Number.isNaN(Date.parse(rule.value))) {
        return "An audience rule has an invalid date.";
      }
    }
  }
  return null;
}

function splitCustomField(value: string) {
  const [slug = "", ...rest] = (value ?? "").split("::");
  return { slug: slug.trim(), expected: rest.join("::") };
}

export function matchesSegment(
  contact: SegmentContact,
  filter: SegmentFilter | null | undefined
): boolean {
  if (!filter?.groups?.length) return true;
  const combine = (results: boolean[], how: "and" | "or") =>
    how === "or" ? results.some(Boolean) : results.every(Boolean);
  return combine(
    filter.groups
      .filter((g) => g.rules.length > 0)
      .map((g) => combine(g.rules.map((r) => matchesRule(contact, r)), g.combinator)),
    filter.combinator
  );
}

function matchesRule(contact: SegmentContact, rule: SegmentRule): boolean {
  switch (rule.field) {
    case "has_tag":
    case "missing_tag": {
      // The builder stores the tag's id; the API also accepts its name.
      const has = contact.tags.some((t) => t.id === rule.value || t.name === rule.value);
      return rule.field === "has_tag" ? has : !has;
    }
    case "platform": {
      const has = contact.channels.some((c) => c.platform === rule.value);
      return rule.operator === "not_equals" ? !has : has;
    }
    case "is_subscribed":
      return String(contact.isSubscribed) === rule.value;
    case "last_interaction": {
      if (!contact.lastInteractionAt) return rule.operator === "before";
      const at = Date.parse(contact.lastInteractionAt);
      const day = Date.parse(rule.value);
      // "after 5 March" starts once that day is over
      return rule.operator === "before" ? at < day : at >= day + 86_400_000;
    }
    case "custom_field": {
      const { slug, expected } = splitCustomField(rule.value);
      const actual = contact.customFields[slug];
      const a = (actual ?? "").toLowerCase();
      const b = expected.toLowerCase();
      switch (rule.operator) {
        case "not_equals":
          return a !== b;
        case "contains":
          return b !== "" && a.includes(b);
        case "gt":
          return a !== "" && Number(a) > Number(b);
        case "lt":
          return a !== "" && Number(a) < Number(b);
        default:
          return actual !== undefined && a === b;
      }
    }
    default:
      return false; // An unknown rule must never widen the audience
  }
}

const PAGE = 500;

/** Every contact of a workspace, however many there are. */
export async function* eachContactPage(
  supabase: SupabaseClient<Database>,
  workspaceId: string
): AsyncGenerator<SegmentContact[]> {
  let after: string | null = null;
  for (;;) {
    let query = supabase
      .from("contacts")
      .select(
        `id, is_subscribed, last_interaction_at,
         contact_tags(tags(id, name)),
         contact_custom_fields(value, custom_field_definitions(slug)),
         contact_channels(channels(id, platform, is_active)),
         conversations(channel_id, late_conversation_id, last_inbound_at)`
      )
      .eq("workspace_id", workspaceId)
      .order("id")
      .limit(PAGE);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`contacts could not be loaded: ${error.message}`);
    const rows = (data ?? []) as unknown as RawContact[];
    if (rows.length > 0) yield rows.map(toSegmentContact);
    if (rows.length < PAGE) return;
    after = rows[rows.length - 1].id;
  }
}

interface RawContact {
  id: string;
  is_subscribed: boolean;
  last_interaction_at: string | null;
  contact_tags: Array<{ tags: { id: string; name: string } | null }>;
  contact_custom_fields: Array<{
    value: string | null;
    custom_field_definitions: { slug: string } | null;
  }>;
  contact_channels: Array<{
    channels: { id: string; platform: string; is_active: boolean } | null;
  }>;
  conversations: Array<{
    channel_id: string;
    late_conversation_id: string | null;
    last_inbound_at: string | null;
  }>;
}

function toSegmentContact(row: RawContact): SegmentContact {
  return {
    id: row.id,
    isSubscribed: row.is_subscribed,
    lastInteractionAt: row.last_interaction_at,
    tags: row.contact_tags.flatMap((t) => (t.tags ? [t.tags] : [])),
    customFields: Object.fromEntries(
      row.contact_custom_fields.flatMap((f) =>
        f.custom_field_definitions ? [[f.custom_field_definitions.slug, f.value ?? ""]] : []
      )
    ),
    channels: row.contact_channels.flatMap((c) => (c.channels?.is_active ? [c.channels] : [])),
    conversations: row.conversations.map((c) => ({
      channelId: c.channel_id,
      lateConversationId: c.late_conversation_id,
      lastInboundAt: c.last_inbound_at,
    })),
  };
}
