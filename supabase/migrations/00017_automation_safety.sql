-- Automation safety + support/marketing features. Safe to run more than once.

-- ── Workspace settings ──────────────────────────────────────────────────────
ALTER TABLE workspaces
  -- Master switch: false stops every automatic message in the workspace.
  ADD COLUMN IF NOT EXISTS automation_enabled boolean NOT NULL DEFAULT true,
  -- How long the bot stays quiet after a person on the team replies (0 = until resumed by hand).
  ADD COLUMN IF NOT EXISTS human_pause_hours integer NOT NULL DEFAULT 24,
  -- Facts every AI Response node may use (prices, policies, FAQs).
  ADD COLUMN IF NOT EXISTS ai_knowledge text,
  -- { timezone, start, end, days: [1..7] }
  ADD COLUMN IF NOT EXISTS business_hours jsonb,
  -- [{ title, text }]
  ADD COLUMN IF NOT EXISTS saved_replies jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ── Conversations ───────────────────────────────────────────────────────────
ALTER TABLE conversations
  -- With is_automation_paused: NULL = paused until resumed by hand.
  ADD COLUMN IF NOT EXISTS automation_paused_until timestamptz,
  -- Start of Meta's 24h messaging window.
  ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz,
  ADD COLUMN IF NOT EXISTS needs_human boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handoff_note text;

CREATE INDEX IF NOT EXISTS idx_conversations_needs_human
  ON conversations(workspace_id) WHERE needs_human;

-- Used to tell our own sends apart from replies typed in the Instagram app.
CREATE INDEX IF NOT EXISTS idx_messages_platform_message_id
  ON messages(platform_message_id) WHERE platform_message_id IS NOT NULL;

-- ── New trigger types ───────────────────────────────────────────────────────
ALTER TABLE triggers DROP CONSTRAINT IF EXISTS triggers_type_check;
ALTER TABLE triggers ADD CONSTRAINT triggers_type_check
  CHECK (type IN ('keyword', 'postback', 'quick_reply', 'welcome', 'default',
                  'comment_keyword', 'story_reply', 'story_mention', 'ref_link'));

-- ── Sequences: overlapping cron runs must not both send a step ──────────────
ALTER TABLE sequence_enrollments ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

-- ── Scheduler heartbeat, so the UI can say when no cron is running ──────────
CREATE TABLE IF NOT EXISTS system_heartbeats (
  name text PRIMARY KEY,
  last_run_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE system_heartbeats ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated users can read heartbeats" ON system_heartbeats;
CREATE POLICY "Authenticated users can read heartbeats" ON system_heartbeats
  FOR SELECT USING (auth.uid() IS NOT NULL);

-- ── Security fixes ──────────────────────────────────────────────────────────
-- 00009 let any signed-in user read, insert and update every tenant's jobs.
-- Only server code with the service role touches this table now.
DROP POLICY IF EXISTS "Authenticated users can insert jobs" ON scheduled_jobs;
DROP POLICY IF EXISTS "Authenticated users can read jobs" ON scheduled_jobs;
DROP POLICY IF EXISTS "Authenticated users can update jobs" ON scheduled_jobs;

-- These run as their owner, so they must not be callable from the public API.
REVOKE EXECUTE ON FUNCTION increment_unread(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION increment_broadcast_sent(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION increment_broadcast_failed(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE EXECUTE ON FUNCTION increment_unread(uuid, text) FROM anon, authenticated;
    REVOKE EXECUTE ON FUNCTION increment_broadcast_sent(uuid) FROM anon, authenticated;
    REVOKE EXECUTE ON FUNCTION increment_broadcast_failed(uuid) FROM anon, authenticated;
    GRANT EXECUTE ON FUNCTION increment_unread(uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION increment_broadcast_sent(uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION increment_broadcast_failed(uuid) TO service_role;
  END IF;
END $$;

-- Members could only see their own row, so owners could not remove anyone.
-- is_workspace_member is SECURITY DEFINER, so this does not recurse.
DROP POLICY IF EXISTS "Members can view their workspace memberships" ON workspace_members;
CREATE POLICY "Members can view their workspace memberships" ON workspace_members
  FOR SELECT USING (user_id = auth.uid() OR is_workspace_member(workspace_id));

-- The original policy joined the table to itself, which Postgres rejects as
-- infinite recursion on every read.
DROP POLICY IF EXISTS "Users can view contact custom fields" ON contact_custom_fields;
CREATE POLICY "Users can view contact custom fields" ON contact_custom_fields
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.id = contact_custom_fields.contact_id
        AND is_workspace_member(c.workspace_id)
    )
  );
