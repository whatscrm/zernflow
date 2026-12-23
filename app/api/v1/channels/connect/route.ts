import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { createZernioClient, type Zernio } from "@/lib/zernio-client";
import { PLATFORMS, isSupportedPlatform } from "@/lib/platforms";

/**
 * POST /api/v1/channels/connect { platform, profileId? }
 *
 * Returns Zernio's connect URL. Zernio handles the whole flow (OAuth, page
 * selection...) and redirects back to our callback page. Any number of accounts
 * can be connected, also several of the same platform.
 */
export async function POST(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  if (!ctx.workspace.late_api_key_encrypted) {
    return apiError("Zernio API key not configured. Go to Settings first.");
  }

  const { platform, profileId } = await readJson(request);
  if (!isSupportedPlatform(platform)) {
    return apiError(`Unsupported platform. Must be one of: ${PLATFORMS.join(", ")}`);
  }

  try {
    const zernio = createZernioClient(ctx.workspace.late_api_key_encrypted);
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000")
      .trim()
      .replace(/\/$/, "");
    const res = await zernio.connect.getConnectUrl({
      path: { platform },
      query: {
        profileId: await resolveProfile(zernio, ctx.workspace.name, profileId),
        redirect_url: `${appUrl}/dashboard/channels/callback`,
      },
    });
    if (!res.data?.authUrl) return apiError("Zernio returned no connect link", 502);
    return NextResponse.json({ authUrl: res.data.authUrl });
  } catch (error) {
    console.error("Failed to get connect URL:", error);
    return apiError(`Connection failed: ${error instanceof Error ? error.message : error}`, 502);
  }
}

async function resolveProfile(zernio: Zernio, name: string, wanted: unknown): Promise<string> {
  const profiles = ((await zernio.profiles.listProfiles()).data?.profiles ?? []) as Array<{
    _id?: string;
    isDefault?: boolean;
  }>;
  const profile =
    profiles.find((p) => p._id === wanted) ?? profiles.find((p) => p.isDefault) ?? profiles[0];
  if (profile?._id) return profile._id;
  const created = await zernio.profiles.createProfile({ body: { name } });
  const id = created.data?.profile?._id;
  if (!id) throw new Error("No Zernio profile exists and none could be created");
  return id;
}
