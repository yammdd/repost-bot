/** Permission and scope resolution for server vs. personal BYOK AI translation configs. */

import type { DiscordInteraction } from "../discord.js";

export const PERMISSION_ADMINISTRATOR = 1n << 3n; // 8n
export const PERMISSION_MANAGE_GUILD = 1n << 5n; // 32n

export type ScopeKind = "guild" | "user";

export type ConfigScopeResult =
  | {
      readonly ok: true;
      readonly scopeId: string;
      readonly kind: ScopeKind;
      readonly label: string;
      readonly callerId: string;
      readonly isGuildAdmin: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: "admin_required" | "missing_user";
    };

export function getInteractionCallerId(interaction: DiscordInteraction): string {
  return interaction.member?.user?.id ?? interaction.user?.id ?? "";
}

export function hasGuildAdminPermission(interaction: DiscordInteraction): boolean {
  const raw = interaction.member?.permissions;
  if (!raw || !/^\d+$/.test(raw)) return false;
  const perms = BigInt(raw);
  return (
    (perms & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR ||
    (perms & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD
  );
}

export function resolveConfigScope(
  interaction: DiscordInteraction,
  requestedScope?: string,
  options: { requireAdminForGuild?: boolean } = {},
): ConfigScopeResult {
  const callerId = getInteractionCallerId(interaction);
  if (!callerId) {
    return { ok: false, reason: "missing_user" };
  }

  const requireAdmin = options.requireAdminForGuild ?? true;
  const inGuild = Boolean(interaction.guild_id && interaction.member);

  if (!inGuild || requestedScope === "personal") {
    return {
      ok: true,
      scopeId: `user:${callerId}`,
      kind: "user",
      label: "Personal",
      callerId,
      isGuildAdmin: inGuild ? hasGuildAdminPermission(interaction) : false,
    };
  }

  const isAdmin = hasGuildAdminPermission(interaction);
  if (requireAdmin && !isAdmin) {
    return { ok: false, reason: "admin_required" };
  }

  return {
    ok: true,
    scopeId: `guild:${interaction.guild_id}`,
    kind: "guild",
    label: "Server",
    callerId,
    isGuildAdmin: isAdmin,
  };
}

export function resolveTranslationScopes(interaction: DiscordInteraction): string[] {
  const callerId = getInteractionCallerId(interaction);
  const scopes: string[] = [];
  if (interaction.guild_id) {
    scopes.push(`guild:${interaction.guild_id}`);
  }
  if (callerId) {
    scopes.push(`user:${callerId}`);
  }
  return scopes;
}
