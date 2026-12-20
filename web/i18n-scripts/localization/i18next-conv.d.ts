// Minimal ambient types for i18next-conv, which ships no .d.ts and has no published
// @types package. Declares only the function and options this directory consumes
// (i18nextToPo), not the full CLI/MO/gettext-to-JSON API surface.
declare module 'i18next-conv' {
  export interface I18nextToPoOptions {
    language?: string;
    foldLength?: number;
    ctxSeparator?: string;
    project?: string;
  }

  export function i18nextToPo(
    locale: string,
    body: string | Buffer,
    options?: I18nextToPoOptions,
  ): Promise<Buffer>;
}
