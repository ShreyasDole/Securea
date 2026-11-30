-- PF-06: persisted chat conversations, messages and user-approved memories. Owner-only access is enforced in code
-- (conversations/store.ts filters every query by user_id).
CREATE TABLE IF NOT EXISTS app.conversations (
  id          text PRIMARY KEY,
  user_id     text NOT NULL,
  title       text NOT NULL DEFAULT 'New conversation',
  investor_id text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived    boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON app.conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS conversations_title_fts ON app.conversations USING gin (to_tsvector('english', title));

CREATE TABLE IF NOT EXISTS app.messages (
  id              bigserial PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES app.conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  text            text NOT NULL DEFAULT '',
  blocks          jsonb NOT NULL DEFAULT '[]'::jsonb,
  sources         jsonb NOT NULL DEFAULT '[]'::jsonb,
  tools_used      text[] NOT NULL DEFAULT '{}',
  engine          text,
  feedback        smallint CHECK (feedback IN (-1, 1)),
  feedback_note   text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conv_idx ON app.messages (conversation_id, id);
CREATE INDEX IF NOT EXISTS messages_text_fts ON app.messages USING gin (to_tsvector('english', text));

CREATE TABLE IF NOT EXISTS app.memories (
  id                bigserial PRIMARY KEY,
  user_id           text NOT NULL,
  investor_id       text,
  fact              text NOT NULL,
  source_message_id bigint REFERENCES app.messages(id) ON DELETE SET NULL,
  approved          boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memories_user_idx ON app.memories (user_id, approved);
CREATE INDEX IF NOT EXISTS memories_fact_fts ON app.memories USING gin (to_tsvector('english', fact));
