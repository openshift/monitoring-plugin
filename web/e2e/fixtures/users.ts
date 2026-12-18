import path from 'node:path';

export interface User {
  username: string;
  password: string;
}

export const authFile = (index: number): string =>
  path.join(__dirname, '..', '.auth', `user-${index}.json`);

// E2E_LOGIN_USERS uses the `user:pass,user:pass` format written by the CI idp-htpasswd step.
export const parseUsers = (value: string | undefined): User[] =>
  (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf(':');
      if (separator <= 0) {
        throw new Error('Every E2E_LOGIN_USERS entry must be "user:password"');
      }
      return { username: entry.slice(0, separator), password: entry.slice(separator + 1) };
    });

export const getUser = (index: number): User => {
  const users = parseUsers(process.env.E2E_LOGIN_USERS);
  if (users.length === 0) {
    throw new Error('E2E_LOGIN_USERS is not set; the console requires login (user:password,...)');
  }
  const user = users[index];
  if (!user) {
    throw new Error(
      `E2E_LOGIN_USERS has ${users.length} user(s); no user at position ${index + 1}`,
    );
  }
  return user;
};
