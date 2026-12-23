import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

const positive = (value: string | null, fallback: number) => {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** GET /api/v1/contacts?search=&tag=&subscribed=&limit=&offset= */
export async function GET(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const params = request.nextUrl.searchParams;
  const tag = params.get("tag");
  const subscribed = params.get("subscribed");
  const limit = Math.min(positive(params.get("limit"), 50), 1000) || 50;
  const offset = positive(params.get("offset"), 0);

  // A second, inner-joined copy of the tags filters contacts in the database
  // while contact_tags still lists all of a contact's tags.
  let query = ctx.supabase
    .from("contacts")
    .select(
      `*, contact_tags(tag_id, tags(id, name, color)), contact_channels(platform_sender_id, channel_id, channels(platform))${
        tag ? ", tag_filter:contact_tags!inner(tags!inner(name))" : ""
      }` as "*",
      { count: "exact" }
    )
    .eq("workspace_id", ctx.workspace.id)
    .order("last_interaction_at", { ascending: false, nullsFirst: false })
    .order("id")
    .range(offset, offset + limit - 1);

  // Commas, brackets and quotes would end the filter and start another one.
  const search = params.get("search")?.replace(/[,()"\\%*]/g, " ").trim();
  if (search) query = query.or(`display_name.ilike.%${search}%,email.ilike.%${search}%`);
  if (tag) query = query.eq("tag_filter.tags.name" as "id", tag);
  if (subscribed === "true" || subscribed === "false") {
    query = query.eq("is_subscribed", subscribed === "true");
  }

  const { data, error, count } = await query;
  if (error) return apiError(error.message, 500);
  const contacts = (data ?? []).map((row) => {
    const { tag_filter: _filter, ...contact } = row as Record<string, unknown>;
    return contact;
  });
  return NextResponse.json({ contacts, total: count });
}
