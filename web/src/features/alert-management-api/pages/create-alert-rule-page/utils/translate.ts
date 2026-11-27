/** The slice of i18next's `t` that rule messages need; tests pass a stub. */
export type Translate = (key: string) => string;

/** For callers that only need to know whether there is a message, not its text. */
export const untranslated: Translate = (key) => key;
