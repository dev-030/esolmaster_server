import { speakable } from './speakable';

describe('speakable', () => {
  it.each([
    ['The bus leaves at 9:15.', 'The bus leaves at 9 15.'],
    ['It opens at 9:00.', "It opens at 9 o'clock."],
    ['Come at 10:05 am.', 'Come at 10 oh 5 a.m.'],
    ['Open 9am to 5.30pm.', 'Open 9 a.m. to 5 30 p.m.'],
    ['Meet at 3 PM, please.', 'Meet at 3 p.m., please.'],
    ['Call 07700 900123.', 'Call oh 7 7 oh oh, 9 oh oh 1 2 3.'],
    ['On 12/03/2026.', 'On the 12th of March 2026.'],
    ['On 1/2/2027 and 22/11/2026', 'On the 1st of February 2027 and the 22nd of November 2026'],
  ])('%s', (input, output) => expect(speakable(input)).toBe(output));

  it('leaves prices, percentages, room numbers and plain decimals alone', () => {
    const text = 'It costs £3.50, a stamp is 85p, 20% off in room 214. It is 2.5 metres.';
    expect(speakable(text)).toBe(text);
  });

  it('does not treat words like "I am" as a time', () => {
    expect(speakable('I am 9 am I')).toBe('I am 9 a.m. I');
    expect(speakable('Item 4 amps')).toBe('Item 4 amps');
  });
});
