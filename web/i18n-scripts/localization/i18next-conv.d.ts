declare module 'i18next-conv' {
  export interface I18nextToPoOptions {
    language?: string;
    foldLength?: number;
    ctxSeparator?: string;
    project?: string;
  }

  export function gettextToI18next(locale: string, body: Buffer): Promise<string>;

  export function i18nextToPo(
    locale: string,
    body: string | Buffer,
    options?: I18nextToPoOptions,
  ): Promise<Buffer>;
}
