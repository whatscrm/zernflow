-- Chat assignment, internal notes and the CRM connection. Safe to run more than once.

-- conversations.assigned_to exists since 00001; this makes "My chats" fast.
CREATE INDEX IF NOT EXISTS idx_conversations_assigned_to
  ON conversations(workspace_id, assigned_to) WHERE assigned_to IS NOT NULL;

-- ── Internal notes on a chat. Never sent to the customer. ───────────────────
CREATE TABLE IF NOT EXISTS conversation_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  text text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversation_notes_conversation
  ON conversation_notes(conversation_id, created_at);
ALTER TABLE conversation_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can read notes" ON conversation_notes;
CREATE POLICY "Members can read notes" ON conversation_notes
  FOR SELECT USING (is_workspace_member(workspace_id));
DROP POLICY IF EXISTS "Members can write notes" ON conversation_notes;
CREATE POLICY "Members can write notes" ON conversation_notes
  FOR INSERT WITH CHECK (
    author_id = auth.uid()
    AND is_workspace_member(workspace_id)
    AND EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = conversation_id AND c.workspace_id = conversation_notes.workspace_id
    )
  );
DROP POLICY IF EXISTS "Authors can delete their notes" ON conversation_notes;
CREATE POLICY "Authors can delete their notes" ON conversation_notes
  FOR DELETE USING (author_id = auth.uid() AND is_workspace_member(workspace_id));

-- ── CRM connection (docs/crm-connection.md) ─────────────────────────────────
-- Which chat belongs to which lead. Written by server code only.
CREATE TABLE IF NOT EXISTS crm_links (
  conversation_id uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  lead_id text NOT NULL,
  lead_url text,
  -- The chat up to here is covered by the summary the CRM has.
  summarized_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE crm_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Members can read CRM links" ON crm_links;
CREATE POLICY "Members can read CRM links" ON crm_links
  FOR SELECT USING (is_workspace_member(workspace_id));

-- Requests waiting to be delivered. The id is the requestId, so a repeat is recognised.
CREATE TABLE IF NOT EXISTS crm_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('LEAD_SEND', 'CONVERSATION_SUMMARY', 'MARKETING_PREFERENCE')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crm_outbox_due
  ON crm_outbox(next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_crm_outbox_conversation
  ON crm_outbox(conversation_id, created_at);
-- A flow in a loop, or two clicks, must not queue the same lead or summary twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_outbox_one_waiting
  ON crm_outbox(conversation_id, type)
  WHERE status = 'pending' AND type <> 'MARKETING_PREFERENCE';
-- No policy: it holds contact data on its way out, for server code only.
ALTER TABLE crm_outbox ENABLE ROW LEVEL SECURITY;
