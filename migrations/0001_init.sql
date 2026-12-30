-- D1 Schema for repost-bot optional BYOK AI translation (Cloudflare Workers)
-- Privacy invariant: NO Discord messages, media bytes, or post contents are stored except bounded short-TTL translation cache.

CREATE TABLE IF NOT EXISTS vault_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_credentials (
  scope_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  endpoint_host TEXT NOT NULL,
  model TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_preferences (
  scope_id TEXT PRIMARY KEY,
  target_language TEXT NOT NULL DEFAULT 'en',
  updated_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ui_sessions (
  session_id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ui_sessions_expires
  ON ui_sessions (expires_at_ms);

CREATE TABLE IF NOT EXISTS translation_cache (
  cache_key TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_translation_cache_scope
  ON translation_cache (scope_id);

CREATE INDEX IF NOT EXISTS idx_translation_cache_expires
  ON translation_cache (expires_at_ms);
