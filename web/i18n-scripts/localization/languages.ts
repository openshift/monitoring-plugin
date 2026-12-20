export const LANGUAGES = ['ja', 'zh-cn', 'ko', 'fr', 'es'] as const;

export type Language = (typeof LANGUAGES)[number];

const LOCALE_DIR_OVERRIDES: ReadonlyMap<string, string> = new Map([['zh-cn', 'zh']]);

export function localeDirFor(language: string): string {
  return LOCALE_DIR_OVERRIDES.get(language) ?? language;
}
