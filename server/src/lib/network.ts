import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

/*
 * The network a request came from, kept as a mark: the same for one home, office or phone line, and
 * no way back to the address. An address's last part changes within a network, so it's left out:
 * 1.2.3.x is one network, and so is what an IPv6 provider hands one customer at most (a /48).
 */

/** An IPv6 address's first three groups, those a :: stands for as 0. */
function firstGroups(ip: string): string {
  const [head, tail] = ip.toLowerCase().split('::');
  const groups = head.split(':').filter((g) => g !== '');
  if (tail !== undefined) {
    const after = tail.split(':').filter((g) => g !== '');
    while (groups.length + after.length < 8) groups.push('0');
    groups.push(...after);
  }
  return groups.slice(0, 3).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** The network's mark, its kind first (4: or 6:); null when the address isn't known. */
export function networkOf(ip: string, pepper: string): string | null {
  // Node says an IPv4 address this way on a socket open to both kinds.
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  let kind: string;
  let network: string;
  if (isIPv4(plain)) {
    kind = '4';
    network = plain.split('.').slice(0, 3).join('.');
  } else if (isIPv6(plain)) {
    kind = '6';
    network = firstGroups(plain);
  } else {
    return null;
  }
  return `${kind}:${createHmac('sha256', pepper).update(`network:${network}`).digest('base64url')}`;
}
