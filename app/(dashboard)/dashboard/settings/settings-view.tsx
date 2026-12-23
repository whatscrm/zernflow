"use client";

import { useState } from "react";
import {
  Settings,
  Key,
  Hash,
  Save,
  Plus,
  X,
  Check,
  Eye,
  EyeOff,
  Plug,
  Loader2,
  ExternalLink,
  Users,
  ChevronRight,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import type { GlobalKeyword, GlobalKeywordAction } from "@/lib/keywords";
import type { BusinessHours } from "@/lib/automation-state";
import {
  AutomationSection,
  BusinessHoursSection,
  KnowledgeSection,
  SavedRepliesSection,
  type SavedReply,
} from "./automation-sections";

interface WorkspaceSettings {
  id: string;
  name: string;
  hasApiKey: boolean;
  hasAiKey: boolean;
  globalKeywords: GlobalKeyword[];
  automationEnabled: boolean;
  humanPauseHours: number;
  aiKnowledge: string;
  businessHours: BusinessHours | null;
  savedReplies: SavedReply[];
  /** Last time the scheduler ran, if ever. */
  schedulerLastRun: string | null;
}

const KEYWORD_ACTIONS: Array<{ value: GlobalKeywordAction; label: string }> = [
  { value: "human", label: "Hand over to a person" },
  { value: "unsubscribe", label: "Opt out" },
  { value: "subscribe", label: "Opt back in" },
];

interface TestResult {
  success: boolean;
  accountCount?: number;
  error?: string;
  warning?: string;
}

export function SettingsView({
  workspace,
}: {
  workspace: WorkspaceSettings;
}) {
  const [name, setName] = useState(workspace.name);
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [aiKey, setAiKey] = useState("");
  const [showAiKey, setShowAiKey] = useState(false);
  // Words saved before actions existed never did anything; "human" is offered for them.
  const [keywords, setKeywords] = useState<GlobalKeyword[]>(workspace.globalKeywords);
  const [newKeyword, setNewKeyword] = useState("");
  const [newAction, setNewAction] = useState<GlobalKeywordAction>("human");
  const [automationEnabled, setAutomationEnabled] = useState(workspace.automationEnabled);
  const [humanPauseHours, setHumanPauseHours] = useState(workspace.humanPauseHours);
  const [aiKnowledge, setAiKnowledge] = useState(workspace.aiKnowledge);
  const [businessHours, setBusinessHours] = useState(workspace.businessHours);
  const [savedReplies, setSavedReplies] = useState(workspace.savedReplies);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  function addKeyword() {
    const trimmed = newKeyword.trim().toLowerCase();
    if (!trimmed) return;
    setKeywords((prev) => [
      ...prev.filter((k) => k.keyword !== trimmed),
      { keyword: trimmed, action: newAction },
    ]);
    setNewKeyword("");
  }

  function removeKeyword(kw: string) {
    setKeywords((prev) => prev.filter((k) => k.keyword !== kw));
  }

  async function handleTestConnection(): Promise<boolean> {
    const keyToTest = apiKey.trim();
    if (!keyToTest) return false;

    setTesting(true);
    setTestResult(null);

    try {
      const res = await fetch("/api/v1/channels/test-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: keyToTest, workspaceId: workspace.id }),
      });

      const data = await res.json();

      if (!res.ok || data.error) {
        setTestResult({
          success: false,
          error: data.error || `Connection failed (${res.status})`,
        });
        return false;
      }

      const accounts = data.accounts || [];
      setTestResult({
        success: true,
        accountCount: accounts.length,
        warning: data.synced?.webhookError
          ? `Messages will not arrive yet, the webhook could not be registered: ${data.synced.webhookError}`
          : undefined,
      });

      // Key was saved and channels synced server-side
      setApiKey("");
      return true;
    } catch {
      setTestResult({
        success: false,
        error: "Could not reach the Zernio API. Please check your network connection.",
      });
      return false;
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);

    try {
      const supabase = createClient();

      const update: Record<string, unknown> = {
        name: name.trim(),
        global_keywords: keywords,
        automation_enabled: automationEnabled,
        human_pause_hours: humanPauseHours,
        ai_knowledge: aiKnowledge.trim() || null,
        business_hours: businessHours,
        saved_replies: savedReplies.filter((r) => r.text.trim()),
      };

      // A new Zernio key goes through the server: it must be valid, and the
      // webhook has to be registered with it or no message ever arrives.
      if (apiKey.trim() && !(await handleTestConnection())) {
        throw new Error("The Zernio key was not saved. See the message under the key.");
      }
      if (aiKey.trim()) {
        update.ai_api_key = aiKey.trim();
      }

      const { error: updateError } = await supabase
        .from("workspaces")
        .update(update)
        .eq("id", workspace.id)
        .select("id")
        .single();

      if (updateError) {
        console.error("Settings save error:", updateError);
        throw new Error(updateError.message);
      }

      setSaved(true);
      setAiKey("");
      setTimeout(() => setSaved(false), 3000);
    } catch (err) {
      console.error("Failed to save settings:", err);
      setError(err instanceof Error ? err.message : "Failed to save settings. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-border px-8 py-6">
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage your workspace settings
        </p>
      </div>

      {/* Settings form */}
      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-2xl space-y-8 px-8 py-8">
          {/* Workspace name */}
          <section>
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">General</h2>
            </div>
            <div className="mt-4">
              <label className="text-xs font-medium text-muted-foreground">
                Workspace Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </section>

          <hr className="border-border" />

          <AutomationSection
            enabled={automationEnabled}
            onEnabledChange={setAutomationEnabled}
            pauseHours={humanPauseHours}
            onPauseHoursChange={setHumanPauseHours}
            schedulerLastRun={workspace.schedulerLastRun}
          />

          <hr className="border-border" />

          {/* Zernio API Key */}
          <section>
            <div className="flex items-center gap-2">
              <Key className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">Zernio API Key</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Your Zernio API key is used to connect with social media platforms.
              {workspace.hasApiKey && " A key is currently configured."}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground">
              You can get your API key from your{" "}
              <a
                href="https://zernio.com/dashboard/settings/api"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-primary underline underline-offset-2 hover:opacity-80"
              >
                Zernio dashboard
                <ExternalLink className="h-3 w-3" />
              </a>
              . Sign up at{" "}
              <a
                href="https://zernio.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-2 hover:opacity-80"
              >
                zernio.com
              </a>{" "}
              if you don&apos;t have an account yet.
            </p>

            <div className="mt-4 relative">
              <input
                type={showApiKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  // Clear test result when key changes
                  if (testResult) setTestResult(null);
                }}
                placeholder={
                  workspace.hasApiKey
                    ? "Enter a new key to replace the current one"
                    : "Enter your Zernio API key"
                }
                className="w-full rounded-lg border border-input bg-background px-3 py-2 pr-10 text-sm font-mono placeholder:text-muted-foreground placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                type="button"
                onClick={() => setShowApiKey(!showApiKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showApiKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* Connect button */}
            <div className="mt-3 flex items-center gap-3">
              <button
                onClick={() => handleTestConnection()}
                disabled={!apiKey.trim() || testing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plug className="h-3.5 w-3.5" />
                )}
                {testing ? "Connecting..." : "Connect"}
              </button>

              {testResult && testResult.success && (
                <span className="flex items-center gap-1 text-xs text-green-600">
                  <Check className="h-3.5 w-3.5" />
                  Connected ({testResult.accountCount}{" "}
                  {testResult.accountCount === 1 ? "account" : "accounts"}{" "}
                  found)
                </span>
              )}

              {testResult && (testResult.error || testResult.warning) && (
                <span className="text-xs text-red-600">
                  {testResult.error ?? testResult.warning}
                </span>
              )}
            </div>

            {workspace.hasApiKey && !testResult && (
              <p className="mt-1.5 flex items-center gap-1 text-xs text-green-600">
                <Check className="h-3 w-3" />
                API key configured
              </p>
            )}
          </section>

          <hr className="border-border" />

          {/* AI Gateway API Key */}
          <section>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">AI Gateway</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Required for the AI Response flow node. Uses{" "}
              <a
                href="https://vercel.com/ai-gateway"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-primary underline underline-offset-2 hover:opacity-80"
              >
                Vercel AI Gateway
                <ExternalLink className="h-3 w-3" />
              </a>{" "}
              to access OpenAI, Anthropic, and Google models with a single key.
              {workspace.hasAiKey && " A key is currently configured."}
            </p>

            <div className="mt-4 relative">
              <input
                type={showAiKey ? "text" : "password"}
                value={aiKey}
                onChange={(e) => setAiKey(e.target.value)}
                placeholder={
                  workspace.hasAiKey
                    ? "Enter a new key to replace the current one"
                    : "Enter your AI Gateway API key"
                }
                className="w-full rounded-lg border border-input bg-background px-3 py-2 pr-10 text-sm font-mono placeholder:text-muted-foreground placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                type="button"
                onClick={() => setShowAiKey(!showAiKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showAiKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>

            {workspace.hasAiKey && (
              <p className="mt-1.5 flex items-center gap-1 text-xs text-green-600">
                <Check className="h-3 w-3" />
                AI Gateway key configured
              </p>
            )}
          </section>

          <hr className="border-border" />

          <KnowledgeSection value={aiKnowledge} onChange={setAiKnowledge} />

          <hr className="border-border" />

          <SavedRepliesSection value={savedReplies} onChange={setSavedReplies} />

          <hr className="border-border" />

          <BusinessHoursSection value={businessHours} onChange={setBusinessHours} />

          <hr className="border-border" />

          {/* Control words */}
          <section>
            <div className="flex items-center gap-2">
              <Hash className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">Control Words</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Words that work in every chat, before any flow. The whole message has to be the word. STOP and UNSUBSCRIBE always opt a contact out, unless you set your own opt-out words here.
            </p>

            {/* Keyword input */}
            <div className="mt-4 flex gap-2">
              <input
                type="text"
                value={newKeyword}
                onChange={(e) => setNewKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addKeyword();
                  }
                }}
                placeholder="For example: human"
                className="flex-1 rounded-lg border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <select
                value={newAction}
                onChange={(e) => setNewAction(e.target.value as GlobalKeywordAction)}
                aria-label="What the word does"
                className="rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {KEYWORD_ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
              <button
                aria-label="Add word"
                onClick={addKeyword}
                disabled={!newKeyword.trim()}
                className="rounded-lg bg-secondary px-3 py-2 text-sm font-medium text-secondary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            {/* Keyword list */}
            {keywords.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {keywords.map(({ keyword: kw, action }) => (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium"
                  >
                    {kw}
                    <span className="font-normal text-muted-foreground">
                      {KEYWORD_ACTIONS.find((a) => a.value === action)?.label ?? "does nothing"}
                    </span>
                    <button
                      aria-label={`Remove ${kw}`}
                      onClick={() => removeKeyword(kw)}
                      className="ml-0.5 rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground/70">
                No extra words set
              </p>
            )}
          </section>

          <hr className="border-border" />

          {/* Team */}
          <section>
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">Team</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Manage workspace members and invitations.
            </p>
            <Link
              href="/dashboard/settings/team"
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
            >
              <Users className="h-4 w-4" />
              Manage Team
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            </Link>
          </section>

          <hr className="border-border" />

          {/* Save button */}
          <div className="flex items-center gap-3">
            <button
              onClick={handleSave}
              disabled={saving || !name.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {saving ? (
                <>
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  Save Changes
                </>
              )}
            </button>

            {saved && (
              <span className="flex items-center gap-1 text-sm text-green-600">
                <Check className="h-4 w-4" />
                Settings saved
              </span>
            )}

            {error && (
              <span className="text-sm text-red-600">
                {error}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
