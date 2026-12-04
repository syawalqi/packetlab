/**
 * Pure IPv4 address, subnet mask, wildcard, and longest-prefix-match utilities.
 */

export function isValidIp(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
    if (p.length > 1 && p.startsWith('0')) return false;
  }
  return true;
}

export function parseIp(ip: string): number {
  if (!isValidIp(ip)) {
    throw new Error(`Invalid IPv4 address: ${ip}`);
  }
  const [a, b, c, d] = ip.trim().split('.').map(Number);
  return (((a << 24) >>> 0) | (b << 16) | (c << 8) | d) >>> 0;
}

export function formatIp(num: number): string {
  const n = num >>> 0;
  return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

export function isValidMask(mask: string): boolean {
  if (!isValidIp(mask)) return false;
  const n = parseIp(mask);
  if (n === 0) return true; // 0.0.0.0 valid for default route
  const inv = (~n) >>> 0;
  // Valid contiguous mask has inv + 1 as a power of 2
  return (inv & (inv + 1)) === 0;
}

export function maskToCidr(mask: string): number {
  if (!isValidMask(mask)) {
    throw new Error(`Invalid subnet mask: ${mask}`);
  }
  let n = parseIp(mask);
  let bits = 0;
  while (n !== 0) {
    bits += n & 1;
    n >>>= 1;
  }
  return bits;
}

export function cidrToMask(cidr: number): string {
  if (!Number.isInteger(cidr) || cidr < 0 || cidr > 32) {
    throw new Error(`Invalid CIDR prefix length: ${cidr}`);
  }
  if (cidr === 0) return '0.0.0.0';
  const n = (0xffffffff << (32 - cidr)) >>> 0;
  return formatIp(n);
}

export function networkOf(ip: string, mask: string): string {
  const ipN = parseIp(ip);
  const maskN = parseIp(mask);
  return formatIp((ipN & maskN) >>> 0);
}

export function broadcastOf(ip: string, mask: string): string {
  const ipN = parseIp(ip);
  const maskN = parseIp(mask);
  return formatIp(((ipN & maskN) | (~maskN)) >>> 0);
}

export function isSameSubnet(ipA: string, ipB: string, mask: string): boolean {
  const a = parseIp(ipA);
  const b = parseIp(ipB);
  const m = parseIp(mask);
  return ((a & m) >>> 0) === ((b & m) >>> 0);
}

export function matchesPrefix(ip: string, network: string, mask: string): boolean {
  const ipN = parseIp(ip);
  const netN = parseIp(network);
  const maskN = parseIp(mask);
  return ((ipN & maskN) >>> 0) === ((netN & maskN) >>> 0);
}

export function wildcardMatch(ip: string, network: string, wildcard: string): boolean {
  if (!isValidIp(ip) || !isValidIp(network) || !isValidIp(wildcard)) return false;
  const ipN = parseIp(ip);
  const netN = parseIp(network);
  const wcN = parseIp(wildcard);
  const careMask = (~wcN) >>> 0;
  return ((ipN & careMask) >>> 0) === ((netN & careMask) >>> 0);
}

export function maskToWildcard(mask: string): string {
  const m = parseIp(mask);
  return formatIp((~m) >>> 0);
}

export function isUsableHostIp(ip: string, mask: string): boolean {
  if (!isValidIp(ip) || !isValidMask(mask)) return false;
  const cidr = maskToCidr(mask);
  if (cidr === 32) return true;
  if (cidr === 31) return true;
  const ipN = parseIp(ip);
  const netN = parseIp(networkOf(ip, mask));
  const bcastN = parseIp(broadcastOf(ip, mask));
  return ipN > netN && ipN < bcastN;
}

export function ipCompare(a: string, b: string): number {
  const an = parseIp(a);
  const bn = parseIp(b);
  if (an < bn) return -1;
  if (an > bn) return 1;
  return 0;
}

export function isMulticastOrBroadcast(ip: string, subnetMask?: string): boolean {
  if (ip === '255.255.255.255') return true;
  const n = parseIp(ip);
  if ((n >>> 28) === 0xe) return true; // 224.0.0.0/4
  if (subnetMask && isValidMask(subnetMask)) {
    if (ip === broadcastOf(ip, subnetMask)) return true;
  }
  return false;
}
