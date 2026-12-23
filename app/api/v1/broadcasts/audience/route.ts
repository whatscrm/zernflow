import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { resolveAudience } from "@/lib/broadcasts";
import { segmentProblem } from "@/lib/segments";

export const maxDuration = 60;

/** POST { segmentFilter }: how many people a broadcast would reach right now. */
export async function POST(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { segmentFilter } = await readJson(request);
  const problem = segmentProblem(segmentFilter);
  if (problem) return apiError(problem);
  const audience = await resolveAudience(ctx.supabase, ctx.workspace.id, segmentFilter ?? null);
  return NextResponse.json({
    recipients: audience.recipients.length,
    unreachable: audience.unreachable,
  });
}
