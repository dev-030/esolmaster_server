import { generateUsername, usernameBase } from './username';

describe('usernameBase', () => {
  it('joins first and last name', () => {
    expect(usernameBase('Amina', 'Hassan')).toBe('amina_hassan');
  });
  it('drops accents, spaces and symbols', () => {
    expect(usernameBase('José-Luis', "O'Brien Smith")).toBe('joseluis_obriensmith');
  });
  it('pads very short or empty names', () => {
    expect(usernameBase('Li', '')).toBe('learner_li');
    expect(usernameBase('', '')).toBe('learner');
    expect(usernameBase('محمد', '')).toBe('learner');
  });
  it('keeps to 20 characters', () => {
    expect(usernameBase('Bartholomew', 'Wolverhampton').length).toBeLessThanOrEqual(20);
  });
});

describe('generateUsername', () => {
  it('uses the plain name when free', async () => {
    expect(await generateUsername('Amina', 'Hassan', async () => false)).toBe('amina_hassan');
  });
  it('adds 4 digits when the name is taken', async () => {
    const taken = new Set(['amina_hassan']);
    const name = await generateUsername('Amina', 'Hassan', async (u) => taken.has(u));
    expect(name).toMatch(/^amina_hassan_\d{4}$/);
  });
  it('always matches the username rule', async () => {
    const name = await generateUsername('Ünal', 'Çelik', async () => false);
    expect(name).toMatch(/^\w{3,}$/);
  });
});
