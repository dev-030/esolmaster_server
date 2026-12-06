import { randomInt } from 'crypto';

// "Amina Hassan" -> "amina_hassan". Only letters, numbers and _ (the old sign-up rule), 3-20 characters.
export function usernameBase(firstName?: string, lastName?: string): string {
  const clean = (s?: string) =>
    (s ?? '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  const base = [clean(firstName), clean(lastName)].filter(Boolean).join('_').slice(0, 20);
  return base.length >= 3 ? base : `learner${base ? '_' + base : ''}`;
}

// The plain name first, then the name with 4 random digits, until one is free.
export async function generateUsername(
  firstName: string | undefined,
  lastName: string | undefined,
  isTaken: (username: string) => Promise<boolean>,
): Promise<string> {
  const base = usernameBase(firstName, lastName);
  if (!(await isTaken(base))) return base;
  for (let i = 0; i < 8; i++) {
    const candidate = `${base}_${randomInt(1000, 10000)}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  return `${base}_${Date.now().toString(36)}`;
}
