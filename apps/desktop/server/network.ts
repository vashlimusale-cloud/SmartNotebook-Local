import os from 'node:os';

export interface LanCandidate {
  interfaceName: string;
  address: string;
  preferred: boolean;
  score: number;
}

const VIRTUAL_NAME_PATTERNS = [
  /vethernet/i,
  /wsl/i,
  /hyper-v/i,
  /vmware/i,
  /virtualbox/i,
  /docker/i,
  /loopback/i,
  /bluetooth/i,
  /teredo/i,
  /isatap/i,
];

function isPrivateIpv4(addr: string): boolean {
  if (addr.startsWith('10.')) return true;
  if (addr.startsWith('192.168.')) return true;
  const parts = addr.split('.').map(Number);
  if (parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

function scoreCandidate(interfaceName: string, address: string): number {
  let score = 0;

  if (isPrivateIpv4(address)) score += 20;
  // Windows Mobile Hotspot default host IP
  if (address.startsWith('192.168.137.')) score += 45;
  if (address.startsWith('192.168.')) score += 15;

  if (/wi-?fi|wlan|wireless/i.test(interfaceName)) score += 50;
  if (/local area connection\*\s*\d+/i.test(interfaceName) && address.startsWith('192.168.137.')) {
    score += 40;
  }
  if (/ethernet/i.test(interfaceName)) score += 25;

  if (VIRTUAL_NAME_PATTERNS.some((re) => re.test(interfaceName))) {
    score -= 60;
  }

  return score;
}

/**
 * Discovers usable LAN IPv4 addresses on this Windows laptop,
 * filtering out loopback and APIPA (169.254.x.x) links.
 */
export function detectLanCandidates(overrideIp?: string): LanCandidate[] {
  const nets = os.networkInterfaces();
  const list: LanCandidate[] = [];

  for (const [name, entries] of Object.entries(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue; // APIPA link-local
      if (info.address.startsWith('127.')) continue;
      list.push({
        interfaceName: name,
        address: info.address,
        preferred: false,
        score: scoreCandidate(name, info.address),
      });
    }
  }

  if (overrideIp && !list.some((c) => c.address === overrideIp)) {
    list.unshift({
      interfaceName: 'Manual Override',
      address: overrideIp,
      preferred: true,
      score: 1000,
    });
  }

  list.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));

  if (list.length > 0) {
    const preferredIdx = overrideIp
      ? Math.max(0, list.findIndex((c) => c.address === overrideIp))
      : 0;
    list[preferredIdx].preferred = true;
  }

  if (list.length === 0) {
    list.push({
      interfaceName: 'Loopback Fallback',
      address: '127.0.0.1',
      preferred: true,
      score: 0,
    });
  }

  return list;
}

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}
