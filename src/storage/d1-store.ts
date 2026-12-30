/** Parameterized D1 storage for target language preferences, UI sessions, and bounded translation cache. */

import {
  DEFAULT_TARGET_LANGUAGE,
  getLanguageSpec,
  type LanguageSpec,
  type SupportedTargetLanguage,
} from "../llm/languages.js";

export interface UiSessionRecord {
  readonly sessionId: string;
  readonly scopeId: string;
  readonly ownerUserId: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly expiresAtMs: number;
}

export interface CachedTranslation {
  readonly detectedLanguage?: string;
  readonly alreadyInTargetLanguage: boolean;
  readonly text?: string;
  readonly sharedText?: string;
  readonly communityNote?: string;
  readonly badge: string;
}

export class D1Store {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async getTargetLanguage(
    scopeId: string | null | undefined,
    defaultLanguage: SupportedTargetLanguage = DEFAULT_TARGET_LANGUAGE,
  ): Promise<SupportedTargetLanguage> {
    if (!scopeId) return defaultLanguage;
    const row = await this.db
      .prepare("SELECT target_language FROM ai_preferences WHERE scope_id = ?")
      .bind(scopeId)
      .first<{ target_language: string }>();
    if (!row) return defaultLanguage;
    return getLanguageSpec(row.target_language, defaultLanguage).code;
  }

  async setTargetLanguage(
    scopeId: string,
    languageCode: string,
    defaultLanguage: SupportedTargetLanguage = DEFAULT_TARGET_LANGUAGE,
  ): Promise<LanguageSpec> {
    const spec = getLanguageSpec(languageCode, defaultLanguage);
    const updatedAtIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    await this.db
      .prepare(
        `INSERT INTO ai_preferences (scope_id, target_language, updated_at_iso)
         VALUES (?, ?, ?)
         ON CONFLICT(scope_id) DO UPDATE SET
           target_language = excluded.target_language,
           updated_at_iso = excluded.updated_at_iso`,
      )
      .bind(scopeId, spec.code, updatedAtIso)
      .run();
    return spec;
  }

  async saveUiSession(
    sessionId: string,
    scopeId: string,
    ownerUserId: string,
    kind: string,
    payload: unknown,
    ttlSeconds = 300,
  ): Promise<void> {
    const now = Date.now();
    const expiresAtMs = now + ttlSeconds * 1000;
    await this.db.batch([
      this.db.prepare("DELETE FROM ui_sessions WHERE expires_at_ms <= ?").bind(now),
      this.db
        .prepare(
          `INSERT INTO ui_sessions (session_id, scope_id, owner_user_id, kind, payload_json, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             scope_id = excluded.scope_id,
             owner_user_id = excluded.owner_user_id,
             kind = excluded.kind,
             payload_json = excluded.payload_json,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .bind(sessionId, scopeId, ownerUserId, kind, JSON.stringify(payload), expiresAtMs),
    ]);
  }

  async getUiSession(sessionId: string): Promise<UiSessionRecord | null> {
    const now = Date.now();
    const row = await this.db
      .prepare(
        `SELECT session_id, scope_id, owner_user_id, kind, payload_json, expires_at_ms
         FROM ui_sessions WHERE session_id = ?`,
      )
      .bind(sessionId)
      .first<{
        session_id: string;
        scope_id: string;
        owner_user_id: string;
        kind: string;
        payload_json: string;
        expires_at_ms: number;
      }>();
    if (!row || row.expires_at_ms <= now) return null;
    return {
      sessionId: row.session_id,
      scopeId: row.scope_id,
      ownerUserId: row.owner_user_id,
      kind: row.kind,
      payloadJson: row.payload_json,
      expiresAtMs: row.expires_at_ms,
    };
  }

  async getCachedTranslation(cacheKey: string): Promise<CachedTranslation | null> {
    const now = Date.now();
    const row = await this.db
      .prepare("SELECT result_json, expires_at_ms FROM translation_cache WHERE cache_key = ?")
      .bind(cacheKey)
      .first<{ result_json: string; expires_at_ms: number }>();
    if (!row || row.expires_at_ms <= now) return null;
    try {
      return JSON.parse(row.result_json) as CachedTranslation;
    } catch {
      return null;
    }
  }

  async setCachedTranslation(
    cacheKey: string,
    scopeId: string,
    result: CachedTranslation,
    ttlSeconds = 3600,
  ): Promise<void> {
    const now = Date.now();
    const expiresAtMs = now + Math.max(60, ttlSeconds) * 1000;
    await this.db.batch([
      this.db.prepare("DELETE FROM translation_cache WHERE expires_at_ms <= ?").bind(now),
      this.db
        .prepare(
          `INSERT INTO translation_cache (cache_key, scope_id, result_json, expires_at_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             scope_id = excluded.scope_id,
             result_json = excluded.result_json,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .bind(cacheKey, scopeId, JSON.stringify(result), expiresAtMs),
    ]);
  }

  async clearScopeCache(scopeId: string): Promise<void> {
    await this.db
      .prepare("DELETE FROM translation_cache WHERE scope_id = ?")
      .bind(scopeId)
      .run();
  }
}
