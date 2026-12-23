import { describe, expect, it } from 'vitest';
import { asWritten, isAsDrawn } from './hindi';

describe('Hindi in the order it’s drawn', () => {
  it('is known by a short i with no letter before it', () => {
    expect(isAsDrawn(['यह', '\u093fकताब'])).toBe(true);
    expect(isAsDrawn(['अ\u093fधकार'])).toBe(true);
    expect(isAsDrawn(['यह', 'किताब', 'फ़िल्म', 'अधिकार'])).toBe(false);
    expect(isAsDrawn(['the', 'lamp'])).toBe(false);
  });

  it('is put in the order it’s read', () => {
    const drawn: Array<[string, string]> = [
      ['\u093fकताब', 'किताब'], ['अ\u093fधकार', 'अधिकार'], ['व्य\u093fक्तगत', 'व्यक्तिगत'], ['\u093fफ़ल्म', 'फ़िल्म'],
      ['शतोर्ं', 'शर्तों'], ['हाडर्वेयर', 'हार्डवेयर'], ['\u093fनधार्\u093fरत', 'निर्धारित'], ['धा\u093fमर्क', 'धार्मिक'], ['प्रकार', 'प्रकार'],
    ];
    for (const [word, right] of drawn) expect(asWritten(word)).toBe(right);
  });
});
