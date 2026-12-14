-- Up Migration

-- ---- conversations ------------------------------------------------------------------------------------------------
CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations (id),
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL CHECK (content <> ''),
  -- only answers carry a grounding verdict and a tool trace; questions never do
  grounded        boolean,
  trace           jsonb,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT messages_verdict_only_on_answers CHECK ((role = 'assistant') = (grounded IS NOT NULL)),
  CONSTRAINT messages_trace_only_on_answers CHECK (role = 'assistant' OR trace IS NULL)
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, id);

CREATE FUNCTION touch_conversation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE conversations SET updated_at = NEW.created_at WHERE id = NEW.conversation_id;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_touch_conversation AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION touch_conversation();

-- ---- tool call audit trail (append-only) --------------------------------------------------------------------------
-- One row per MCP tool call from any client: the in-process copilot, Streamable HTTP clients and stdio clients.
CREATE TABLE tool_calls (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid REFERENCES conversations (id),
  caller          text NOT NULL CHECK (caller IN ('copilot', 'mcp-http', 'mcp-stdio', 'api')),
  tool            text NOT NULL CHECK (tool ~ '^[a-z_]{3,64}$'),
  args            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(args) = 'object'),
  -- jsonb stores keys in a canonical order, so {"a":1,"b":2} and {"b":2,"a":1} hash the same
  args_hash       text GENERATED ALWAYS AS (md5(args::text)) STORED,
  status          text NOT NULL CHECK (status IN ('ok', 'error')),
  source          text NOT NULL CHECK (source IN ('live', 'replay')),
  cache_hit       boolean NOT NULL,
  latency_ms      integer NOT NULL CHECK (latency_ms >= 0),
  error           text,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT tool_calls_error_iff_failed CHECK ((status = 'error') = (error IS NOT NULL)),
  CONSTRAINT tool_calls_no_cached_failures CHECK (NOT (cache_hit AND status = 'error'))
);

-- SLO query (per tool, last N hours): range on created_at, everything else from the index -> index-only scan
CREATE INDEX tool_calls_slo_idx ON tool_calls (created_at, tool) INCLUDE (latency_ms, status, cache_hit);
-- "what failed recently" reads a few rows out of millions: a partial index holds only the failures
CREATE INDEX tool_calls_failures_idx ON tool_calls (created_at DESC) WHERE status = 'error';
CREATE INDEX tool_calls_conversation_idx ON tool_calls (conversation_id) WHERE conversation_id IS NOT NULL;

CREATE FUNCTION forbid_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'tool_calls is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER tool_calls_append_only BEFORE UPDATE OR DELETE ON tool_calls
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_change();
CREATE TRIGGER tool_calls_no_truncate BEFORE TRUNCATE ON tool_calls
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_audit_change();

-- ---- shared read-through cache ------------------------------------------------------------------------------------
-- UNLOGGED: no WAL for a table that is pure derived data; after a crash PostgreSQL empties it, which a cache allows.
CREATE UNLOGGED TABLE tool_cache (
  namespace  text NOT NULL CHECK (namespace IN ('live', 'replay')),
  tool       text NOT NULL,
  args       jsonb NOT NULL CHECK (jsonb_typeof(args) = 'object'),
  args_hash  text GENERATED ALWAYS AS (md5(args::text)) STORED,
  result     jsonb NOT NULL,
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  hits       integer NOT NULL DEFAULT 0 CHECK (hits >= 0),
  PRIMARY KEY (namespace, tool, args_hash),
  CONSTRAINT tool_cache_ttl_positive CHECK (expires_at > fetched_at)
);

-- Down Migration
DROP TABLE tool_cache;
DROP TABLE tool_calls;
DROP FUNCTION forbid_audit_change();
DROP TABLE messages;
DROP FUNCTION touch_conversation();
DROP TABLE conversations;
