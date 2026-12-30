/** OpenAI-compatible AI provider presets for BYOK post translation. */

export interface ProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly defaultBaseUrl: string;
  readonly defaultModel: string;
  readonly isCustom?: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "gemini",
    name: "Google Gemini",
    description: "Fast, free-tier-friendly multilingual translation (gemini-2.5-flash)",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    description: "Low-cost, accurate Asian and multilingual post translation",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
  },
  {
    id: "openai",
    name: "OpenAI",
    description: "Reliable structured JSON translation (gpt-4o-mini / gpt-5-mini)",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "claude",
    name: "Anthropic Claude",
    description: "Natural tone preservation via OpenAI-compatible endpoint",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-haiku-4-5",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    description: "One API key routing to Gemini, Claude, GPT, DeepSeek, Llama",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
  },
  {
    id: "groq",
    name: "Groq",
    description: "Ultra-low-latency translation with Llama 3.3",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
  },
  {
    id: "custom",
    name: "Custom Endpoint",
    description: "Any OpenAI-compatible Base URL (LiteLLM, vLLM, gateway)",
    defaultBaseUrl: "https://",
    defaultModel: "gpt-4o-mini",
    isCustom: true,
  },
];

const PRESET_BY_ID: ReadonlyMap<string, ProviderPreset> = new Map(
  PROVIDER_PRESETS.map((p) => [p.id, p]),
);

export function getPreset(providerId: string): ProviderPreset {
  return (
    PRESET_BY_ID.get(providerId) ??
    PRESET_BY_ID.get("custom") ??
    PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1]!
  );
}
