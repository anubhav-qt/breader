import { WEB } from '../stack/places.ts';

/**
 * What a test's own request to the API says of itself: the app's page, at an address on the internet
 * of its own, as the server counts tries by address and every test here comes from one computer.
 */
export function someoneElse(): Record<string, string> {
  const part = () => Math.floor(Math.random() * 254) + 1;
  return { origin: WEB, 'cf-connecting-ip': `10.${part()}.${part()}.${part()}` };
}
