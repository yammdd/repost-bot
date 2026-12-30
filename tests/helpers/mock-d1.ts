/** Minimal deterministic in-memory D1Database mock for offline unit tests. */

type Row = Record<string, unknown>;

export interface MockD1State {
  vault_meta: Map<string, Row>;
  ai_credentials: Map<string, Row>;
  ai_preferences: Map<string, Row>;
  ui_sessions: Map<string, Row>;
  translation_cache: Map<string, Row>;
}

function normSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

export function createMockD1(): { db: D1Database; state: MockD1State } {
  const state: MockD1State = {
    vault_meta: new Map(),
    ai_credentials: new Map(),
    ai_preferences: new Map(),
    ui_sessions: new Map(),
    translation_cache: new Map(),
  };

  function execRun(sql: string, args: unknown[]): { meta: { changes: number } } {
    const q = normSql(sql);

    if (q.startsWith("INSERT OR IGNORE INTO vault_meta")) {
      const [key, value] = args as [string, string];
      if (!state.vault_meta.has(key)) {
        state.vault_meta.set(key, { key, value });
        return { meta: { changes: 1 } };
      }
      return { meta: { changes: 0 } };
    }

    if (q.startsWith("INSERT INTO ai_credentials")) {
      const [
        scope_id,
        provider_id,
        provider_name,
        endpoint_host,
        model,
        nonce,
        ciphertext,
        updated_at_iso,
      ] = args as string[];
      state.ai_credentials.set(scope_id, {
        scope_id,
        provider_id,
        provider_name,
        endpoint_host,
        model,
        nonce,
        ciphertext,
        updated_at_iso,
      });
      return { meta: { changes: 1 } };
    }

    if (q.startsWith("UPDATE ai_credentials SET model = ?")) {
      const [model, updated_at_iso, scope_id] = args as [string, string, string];
      const existing = state.ai_credentials.get(scope_id);
      if (!existing) return { meta: { changes: 0 } };
      state.ai_credentials.set(scope_id, { ...existing, model, updated_at_iso });
      return { meta: { changes: 1 } };
    }

    if (q.startsWith("DELETE FROM ai_credentials WHERE scope_id = ?")) {
      const [scope_id] = args as [string];
      return { meta: { changes: state.ai_credentials.delete(scope_id) ? 1 : 0 } };
    }

    if (q.startsWith("INSERT INTO ai_preferences")) {
      const [scope_id, target_language, updated_at_iso] = args as [string, string, string];
      state.ai_preferences.set(scope_id, { scope_id, target_language, updated_at_iso });
      return { meta: { changes: 1 } };
    }

    if (q.startsWith("DELETE FROM ui_sessions WHERE expires_at_ms <= ?")) {
      const [now] = args as [number];
      let changes = 0;
      for (const [k, row] of state.ui_sessions.entries()) {
        if (Number(row.expires_at_ms) <= now) {
          state.ui_sessions.delete(k);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }

    if (q.startsWith("INSERT INTO ui_sessions")) {
      const [session_id, scope_id, owner_user_id, kind, payload_json, expires_at_ms] = args as [
        string,
        string,
        string,
        string,
        string,
        number,
      ];
      state.ui_sessions.set(session_id, {
        session_id,
        scope_id,
        owner_user_id,
        kind,
        payload_json,
        expires_at_ms,
      });
      return { meta: { changes: 1 } };
    }

    if (q.startsWith("DELETE FROM translation_cache WHERE expires_at_ms <= ?")) {
      const [now] = args as [number];
      let changes = 0;
      for (const [k, row] of state.translation_cache.entries()) {
        if (Number(row.expires_at_ms) <= now) {
          state.translation_cache.delete(k);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }

    if (q.startsWith("DELETE FROM translation_cache WHERE scope_id = ?")) {
      const [scope_id] = args as [string];
      let changes = 0;
      for (const [k, row] of state.translation_cache.entries()) {
        if (row.scope_id === scope_id) {
          state.translation_cache.delete(k);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }

    if (q.startsWith("INSERT INTO translation_cache")) {
      const [cache_key, scope_id, result_json, expires_at_ms] = args as [
        string,
        string,
        string,
        number,
      ];
      state.translation_cache.set(cache_key, {
        cache_key,
        scope_id,
        result_json,
        expires_at_ms,
      });
      return { meta: { changes: 1 } };
    }

    throw new Error(`Unsupported mock D1 run SQL: ${q}`);
  }

  function execFirst<T>(sql: string, args: unknown[]): T | null {
    const q = normSql(sql);

    if (q === "SELECT value FROM vault_meta WHERE key = ?") {
      const row = state.vault_meta.get(args[0] as string);
      return row ? ({ value: row.value } as T) : null;
    }

    if (q.startsWith("SELECT provider_id, provider_name, endpoint_host, model, updated_at_iso FROM ai_credentials")) {
      const row = state.ai_credentials.get(args[0] as string);
      if (!row) return null;
      return {
        provider_id: row.provider_id,
        provider_name: row.provider_name,
        endpoint_host: row.endpoint_host,
        model: row.model,
        updated_at_iso: row.updated_at_iso,
      } as T;
    }

    if (q.startsWith("SELECT provider_id, provider_name, model, nonce, ciphertext, updated_at_iso FROM ai_credentials")) {
      const row = state.ai_credentials.get(args[0] as string);
      if (!row) return null;
      return {
        provider_id: row.provider_id,
        provider_name: row.provider_name,
        model: row.model,
        nonce: row.nonce,
        ciphertext: row.ciphertext,
        updated_at_iso: row.updated_at_iso,
      } as T;
    }

    if (q === "SELECT target_language FROM ai_preferences WHERE scope_id = ?") {
      const row = state.ai_preferences.get(args[0] as string);
      return row ? ({ target_language: row.target_language } as T) : null;
    }

    if (q.includes("FROM ui_sessions WHERE session_id = ?")) {
      const row = state.ui_sessions.get(args[0] as string);
      return row ? ({ ...row } as T) : null;
    }

    if (q.includes("FROM translation_cache WHERE cache_key = ?")) {
      const row = state.translation_cache.get(args[0] as string);
      if (!row) return null;
      return { result_json: row.result_json, expires_at_ms: row.expires_at_ms } as T;
    }

    throw new Error(`Unsupported mock D1 first SQL: ${q}`);
  }

  function makeStmt(sql: string, args: unknown[] = []) {
    return {
      __sql: sql,
      __args: args,
      bind(...nextArgs: unknown[]) {
        return makeStmt(sql, nextArgs);
      },
      async first<T>() {
        return execFirst<T>(sql, args);
      },
      async run() {
        return execRun(sql, args);
      },
    };
  }

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: Array<{ __sql: string; __args: unknown[] }>) {
      return stmts.map((s) => execRun(s.__sql, s.__args));
    },
  } as unknown as D1Database;

  return { db, state };
}
