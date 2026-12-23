import { NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

export async function GET() {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;

  const { data: channels, error } = await ctx.supabase
    .from("channels")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false });
  if (error) return apiError(error.message, 500);
  return NextResponse.json(channels);
}
