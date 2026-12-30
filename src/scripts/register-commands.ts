/** Register 7 slash-only commands with Discord REST API (no context menu commands). */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LANGUAGE_LIST } from "../llm/languages.js";

function loadDotDevVars(): void {
  for (const name of [".dev.vars", ".env"]) {
    const file = resolve(process.cwd(), name);
    if (!existsSync(file)) continue;
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

loadDotDevVars();

const appId = process.env.DISCORD_APP_ID?.trim();
const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
const devGuildId = process.env.DEV_GUILD_ID?.trim();

if (!appId || !botToken) {
  console.error("Missing DISCORD_APP_ID or DISCORD_BOT_TOKEN (set in env or .dev.vars).");
  process.exit(1);
}

const SCOPE_OPTION = {
  name: "scope",
  description: "Target configuration scope (default: Server in guilds, Personal in DMs)",
  type: 3, // STRING
  required: false,
  choices: [
    { name: "Server (admins only)", value: "server" },
    { name: "Personal (your account)", value: "personal" },
  ],
};

const LANGUAGE_CHOICES = LANGUAGE_LIST.map((lang) => ({
  name: `${lang.label} (${lang.code})`,
  value: lang.code,
}));

// integration_types: [0 = GUILD_INSTALL, 1 = USER_INSTALL]
// contexts: [0 = GUILD, 1 = BOT_DM, 2 = PRIVATE_CHANNEL]
const commands = [
  {
    name: "repost",
    description: "Render a social media post with HQ images and 1080p video via Components V2.",
    type: 1, // CHAT_INPUT
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [
      {
        name: "url",
        description: "Public post URL (X, TikTok, IG, FB, Threads, Reddit, Bluesky, Pixiv, Twitch, Tumblr, YouTube)",
        type: 3, // STRING
        required: true,
      },
      {
        name: "spoiler",
        description: "Hide the rendered card and media behind a spoiler",
        type: 5, // BOOLEAN
        required: false,
      },
      {
        name: "quality",
        description: "Preferred video quality preset (default: best / 1080p)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "Best (1080p / original)", value: "best" },
          { name: "Compact (<= 720p)", value: "compact" },
        ],
      },
      {
        name: "translate",
        description: "Translate post text using your configured BYOK AI key (default target: English)",
        type: 5, // BOOLEAN
        required: false,
      },
      {
        name: "target_lang",
        description: "Override the translation target language for this repost",
        type: 3, // STRING
        required: false,
        choices: LANGUAGE_CHOICES,
      },
    ],
  },
  {
    name: "supported",
    description: "List all 11 supported platforms and usage tips.",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
  },
  {
    name: "config",
    description: "Configure your BYOK AI API key, endpoint, and model for post translation.",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [SCOPE_OPTION],
  },
  {
    name: "model",
    description: "Switch the active AI model for post translation without re-entering your key.",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [
      {
        name: "model_id",
        description: "New model ID to test and activate (omit to open picker)",
        type: 3,
        required: false,
      },
      SCOPE_OPTION,
    ],
  },
  {
    name: "language",
    description: "Set the default target language for post translation (default: English).",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [
      {
        name: "language",
        description: "Default target language",
        type: 3,
        required: true,
        choices: LANGUAGE_CHOICES,
      },
      SCOPE_OPTION,
    ],
  },
  {
    name: "status",
    description: "Show AI translation configuration status (never exposes keys or endpoint URLs).",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [SCOPE_OPTION],
  },
  {
    name: "reset_config",
    description: "Delete saved AI credentials and cached translations for this scope.",
    type: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [SCOPE_OPTION],
  },
];

const endpoint = devGuildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${devGuildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;

const resp = await fetch(endpoint, {
  method: "PUT",
  headers: {
    Authorization: `Bot ${botToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(commands),
});

if (!resp.ok) {
  console.error(`Failed to register commands (HTTP ${resp.status}):`, await resp.text());
  process.exit(1);
}

const registered = (await resp.json()) as Array<{ name: string; type: number; id: string }>;
console.log(
  `Registered ${registered.length} command(s) ${devGuildId ? `in dev guild ${devGuildId}` : "globally"}:`,
);
for (const cmd of registered) {
  console.log(`  - ${cmd.name} (type=${cmd.type}, id=${cmd.id})`);
}
