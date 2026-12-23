import { getWorkspace } from "@/lib/workspace";
import { parseGlobalKeywords } from "@/lib/keywords";
import type { BusinessHours } from "@/lib/automation-state";
import { SettingsView } from "./settings-view";
import type { SavedReply } from "./automation-sections";

export default async function SettingsPage() {
  const { workspace, supabase } = await getWorkspace();
  const { data: heartbeat } = await supabase
    .from("system_heartbeats")
    .select("last_run_at")
    .eq("name", "scheduler")
    .maybeSingle();

  return (
    <SettingsView
      key={workspace.id}
      workspace={{
        id: workspace.id,
        name: workspace.name,
        hasApiKey: !!workspace.late_api_key_encrypted,
        hasAiKey: !!workspace.ai_api_key,
        globalKeywords: parseGlobalKeywords(workspace.global_keywords),
        automationEnabled: workspace.automation_enabled ?? true,
        humanPauseHours: workspace.human_pause_hours ?? 24,
        aiKnowledge: workspace.ai_knowledge ?? "",
        businessHours: (workspace.business_hours as unknown as BusinessHours | null) ?? null,
        savedReplies: (workspace.saved_replies as unknown as SavedReply[] | null) ?? [],
        schedulerLastRun: heartbeat?.last_run_at ?? null,
      }}
    />
  );
}
