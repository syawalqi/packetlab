import {
  broadcastOf,
  formatIp,
  isSameSubnet,
  networkOf,
  parseIp,
} from '../model/ip';
import type { Device, DhcpPool } from '../model/types';
import type { SimFrame, SimPayload } from './frames';
import {
  computeRib,
  findConnectedPortForIp,
  getRouterLogicalPorts,
  longestPrefixMatch,
  sendIpPacketFromDevice,
  type LogicalL3Port,
} from './router';
import type { NetworkSimulator } from './simulator';

function isExcluded(router: Device, ip: string): boolean {
  const n = parseIp(ip);
  for (const r of router.dhcpExcluded) {
    const lo = parseIp(r.low);
    const hi = parseIp(r.high);
    if (n >= Math.min(lo, hi) && n <= Math.max(lo, hi)) {
      return true;
    }
  }
  // Never assign any of the router's own IPs
  for (const iface of Object.values(router.interfaces)) {
    if (iface.ipv4?.address === ip) return true;
    for (const sub of Object.values(iface.subinterfaces)) {
      if (sub.ipv4?.address === ip) return true;
    }
  }
  return false;
}

function findMatchingPool(router: Device, targetSubnetIp: string): DhcpPool | null {
  for (const pool of Object.values(router.dhcpPools)) {
    if (pool.network && pool.mask && isSameSubnet(targetSubnetIp, pool.network, pool.mask)) {
      return pool;
    }
  }
  return null;
}

function allocateIpFromPool(router: Device, pool: DhcpPool, clientMac: string): string | null {
  if (!pool.network || !pool.mask) return null;

  const existing = router.dhcpLeases.find(
    (l) => l.mac.toLowerCase() === clientMac.toLowerCase() && l.poolName === pool.name,
  );
  if (existing && isSameSubnet(existing.ip, pool.network, pool.mask)) {
    return existing.ip;
  }

  const netN = parseIp(networkOf(pool.network, pool.mask));
  const bcastN = parseIp(broadcastOf(pool.network, pool.mask));
  const used = new Set(router.dhcpLeases.map((l) => l.ip));

  for (let addr = netN + 1; addr < bcastN; addr++) {
    const candidate = formatIp(addr);
    if (isExcluded(router, candidate)) continue;
    if (used.has(candidate)) continue;
    return candidate;
  }
  return null;
}

export function handleRouterDhcpPacket(
  sim: NetworkSimulator,
  router: Device,
  ingressPort: LogicalL3Port,
  payload: Extract<SimPayload, { kind: 'dhcp' }>,
): void {
  const ports = getRouterLogicalPorts(sim, router);

  // 1. If this is an offer/ack returning to a relay router (giaddr matches one of our ports), forward to client!
  if ((payload.op === 'offer' || payload.op === 'ack') && payload.giaddr) {
    const relayPort = ports.find((p) => p.ip === payload.giaddr);
    if (relayPort) {
      const frame: SimFrame = {
        srcMac: relayPort.mac,
        dstMac: payload.clientMac,
        vlanTag: relayPort.vlanTag,
        payload: {
          ...payload,
          srcIp: relayPort.ip,
          dstIp: payload.yiaddr || '255.255.255.255',
        },
        l2Hops: 0,
        visitedPoints: [],
      };
      sim.sendFrame(router.id, relayPort.physicalPort, frame);
      return;
    }
  }

  // 2. If this is Discover or Request, check if we have a local matching pool first
  if (payload.op === 'discover' || payload.op === 'request') {
    const lookupIp = payload.giaddr ?? ingressPort.ip;
    const pool = findMatchingPool(router, lookupIp);

    if (pool && pool.network && pool.mask) {
      const assignedIp =
        payload.op === 'request' &&
        payload.yiaddr &&
        isSameSubnet(payload.yiaddr, pool.network, pool.mask)
          ? payload.yiaddr
          : allocateIpFromPool(router, pool, payload.clientMac);

      if (!assignedIp) return;

      const replyOp = payload.op === 'discover' ? 'offer' : 'ack';
      if (replyOp === 'ack') {
        const prevIdx = router.dhcpLeases.findIndex(
          (l) => l.mac.toLowerCase() === payload.clientMac.toLowerCase() && l.poolName === pool.name,
        );
        const lease = {
          ip: assignedIp,
          mask: pool.mask,
          defaultRouter: pool.defaultRouter ?? ingressPort.ip,
          dnsServer: pool.dnsServer,
          mac: payload.clientMac.toLowerCase(),
          poolName: pool.name,
        };
        if (prevIdx >= 0) {
          router.dhcpLeases[prevIdx] = lease;
        } else {
          router.dhcpLeases.push(lease);
        }
      }

      const replyPayload: Extract<SimPayload, { kind: 'dhcp' }> = {
        kind: 'dhcp',
        op: replyOp,
        xid: payload.xid,
        clientMac: payload.clientMac,
        clientIp: assignedIp,
        yiaddr: assignedIp,
        mask: pool.mask,
        router: pool.defaultRouter ?? (payload.giaddr ? payload.giaddr : ingressPort.ip),
        dns: pool.dnsServer,
        giaddr: payload.giaddr,
        serverIp: ingressPort.ip,
        srcIp: ingressPort.ip,
        dstIp: payload.giaddr ?? '255.255.255.255',
        ttl: 64,
      };

      if (payload.giaddr && !ports.some((p) => p.ip === payload.giaddr)) {
        // Send unicast back to relay router via RIB
        const rib = computeRib(sim, router);
        const route = longestPrefixMatch(rib, payload.giaddr);
        if (route?.exitInterface) {
          const outPort = ports.find((p) => p.name === route.exitInterface);
          if (outPort) {
            sendIpPacketFromDevice(sim, router, outPort, route.nextHop ?? payload.giaddr, replyPayload);
            return;
          }
        }
      }

      // Direct broadcast/unicast reply on ingress segment
      const frame: SimFrame = {
        srcMac: ingressPort.mac,
        dstMac: payload.clientMac,
        vlanTag: ingressPort.vlanTag,
        payload: replyPayload,
        l2Hops: 0,
        visitedPoints: [],
      };
      sim.sendFrame(router.id, ingressPort.physicalPort, frame);
      return;
    }

    // 3. No local pool matched; check if ingress port has ip helper-address configured (DHCP Relay)
    if (ingressPort.helperAddresses.length > 0 && !payload.giaddr) {
      const rib = computeRib(sim, router);
      for (const helperIp of ingressPort.helperAddresses) {
        const route = longestPrefixMatch(rib, helperIp);
        if (!route?.exitInterface) continue;
        const outPort = ports.find((p) => p.name === route.exitInterface);
        if (!outPort) continue;

        const relayed: Extract<SimPayload, { kind: 'dhcp' }> = {
          ...payload,
          giaddr: ingressPort.ip,
          srcIp: ingressPort.ip,
          dstIp: helperIp,
          ttl: 64,
          relayed: true,
        };
        const nh = route.nextHop ?? helperIp;
        sendIpPacketFromDevice(sim, router, outPort, nh, relayed);
      }
      return;
    }

    // Also support if helper target is a directly connected subnet without explicit route check fallback
    if (ingressPort.helperAddresses.length > 0 && payload.giaddr) {
      for (const helperIp of ingressPort.helperAddresses) {
        const conn = findConnectedPortForIp(sim, router, helperIp);
        if (!conn) continue;
        sendIpPacketFromDevice(sim, router, conn, helperIp, payload);
      }
    }
  }
}
