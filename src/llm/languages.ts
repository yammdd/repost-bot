/** Supported target languages for optional AI post-text translation (default: English). */

export type SupportedTargetLanguage =
  | "en"
  | "vi"
  | "ja"
  | "ko"
  | "zh"
  | "zh-TW"
  | "es"
  | "fr"
  | "de"
  | "pt"
  | "ru"
  | "th"
  | "id";

export interface LanguageSpec {
  readonly code: SupportedTargetLanguage;
  readonly label: string;
  readonly llmInstruction: string;
}

export const DEFAULT_TARGET_LANGUAGE: SupportedTargetLanguage = "en";

export const LANGUAGE_SPECS: Readonly<Record<SupportedTargetLanguage, LanguageSpec>> = {
  en: {
    code: "en",
    label: "English",
    llmInstruction: "English (clear, natural, faithful to the original tone)",
  },
  vi: {
    code: "vi",
    label: "Vietnamese",
    llmInstruction: "Vietnamese (natural, everyday conversational tone, faithful to the original)",
  },
  ja: {
    code: "ja",
    label: "Japanese",
    llmInstruction: "Japanese (natural, clear, accurate)",
  },
  ko: {
    code: "ko",
    label: "Korean",
    llmInstruction: "Korean (natural, clear, accurate)",
  },
  zh: {
    code: "zh",
    label: "Chinese (Simplified)",
    llmInstruction: "Simplified Chinese (natural, clear, accurate)",
  },
  "zh-TW": {
    code: "zh-TW",
    label: "Chinese (Traditional)",
    llmInstruction: "Traditional Chinese (natural, clear, accurate)",
  },
  es: {
    code: "es",
    label: "Spanish",
    llmInstruction: "Spanish (natural, clear, accurate)",
  },
  fr: {
    code: "fr",
    label: "French",
    llmInstruction: "French (natural, clear, accurate)",
  },
  de: {
    code: "de",
    label: "German",
    llmInstruction: "German (natural, clear, accurate)",
  },
  pt: {
    code: "pt",
    label: "Portuguese",
    llmInstruction: "Portuguese (natural, clear, accurate)",
  },
  ru: {
    code: "ru",
    label: "Russian",
    llmInstruction: "Russian (natural, clear, accurate)",
  },
  th: {
    code: "th",
    label: "Thai",
    llmInstruction: "Thai (natural, clear, accurate)",
  },
  id: {
    code: "id",
    label: "Indonesian",
    llmInstruction: "Indonesian (natural, clear, accurate)",
  },
};

export const LANGUAGE_LIST: readonly LanguageSpec[] = Object.values(LANGUAGE_SPECS);

const LANGUAGE_BY_LOWER = new Map<string, LanguageSpec>(
  LANGUAGE_LIST.map((spec) => [spec.code.toLowerCase(), spec]),
);

export function isSupportedLanguage(code: string | null | undefined): code is SupportedTargetLanguage {
  if (!code) return false;
  return LANGUAGE_BY_LOWER.has(code.trim().toLowerCase());
}

export function getLanguageSpec(
  code: string | null | undefined,
  fallback: SupportedTargetLanguage = DEFAULT_TARGET_LANGUAGE,
): LanguageSpec {
  const normalized = (code ?? "").trim().toLowerCase();
  const matched = LANGUAGE_BY_LOWER.get(normalized);
  if (matched) return matched;
  return LANGUAGE_SPECS[fallback] ?? LANGUAGE_SPECS.en;
}
