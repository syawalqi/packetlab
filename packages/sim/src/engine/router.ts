import {
  broadcastOf,
  ipCompare,
  isSameSubnet,
  maskToCidr,
  matchesPrefix,
  networkOf,
} from '../model/ip';
import type { Device, RibEntry } from '../model/types';
import { isBroadcastOrMulticastMac, type SimFrame, type SimPayload } from './frames';
import type { NetworkSimulator } from './simulator';

export interface LogicalL3Port {
  name: string; // e.g. 'GigabitEthernet0/0' or 'GigabitEthernet0/0.10'
  physicalPort: string;
  vlanTag?: number;
  mac: string;
  ip: string;
  mask: string;
  helperAddresses: string[];
}

export function getRouterLogicalPorts(
  sim: NetworkSimulator,
  device: Device,
): LogicalL3Port[] {
  const ports: LogicalL3Port[] = [];
  if (device.kind !== 'router') return ports;

  for (const [ifName, iface] of Object.entries(device.interfaces)) {
    const physStatus = sim.getInterfaceLinkStatus(device.id, ifName);
    if (physStatus.status !== 'up') continue;

    if (iface.ipv4) {
      ports.push({
        name: ifName,
        physicalPort: ifName,
        mac: iface.mac,
        ip: iface.ipv4.address,
        mask: iface.ipv4.mask,
        helperAddresses: iface.helperAddresses,
      });
    }

    for (const sub of Object.values(iface.subinterfaces)) {
      const subStatus = sim.getInterfaceLinkStatus(device.id, sub.name);
      if (subStatus.status !== 'up') continue;
      if (sub.ipv4 && sub.dot1qVlan !== undefined) {
        ports.push({
          name: sub.name,
          physicalPort: ifName,
          vlanTag: sub.dot1qVlan,
          mac: iface.mac,
          ip: sub.ipv4.address,
          mask: sub.ipv4.mask,
          helperAddresses: sub.helperAddresses,
        });
      }
    }
  }
  return ports;
}

export function findConnectedPortForIp(
  sim: NetworkSimulator,
  device: Device,
  targetIp: string,
): LogicalL3Port | null {
  const ports = getRouterLogicalPorts(sim, device);
  for (const p of ports) {
    if (isSameSubnet(p.ip, targetIp, p.mask)) {
      return p;
    }
  }
  return null;
}

export function computeRib(sim: NetworkSimulator, device: Device): RibEntry[] {
  const entries: RibEntry[] = [];
  if (device.kind !== 'router') return entries;

  const logicalPorts = getRouterLogicalPorts(sim, device);

  // Connected (C) and Local (L)
  for (const p of logicalPorts) {
    const net = networkOf(p.ip, p.mask);
    const cidr = maskToCidr(p.mask);
    entries.push({
      code: 'C',
      destination: net,
      mask: p.mask,
      cidr,
      exitInterface: p.name,
      adminDistance: 0,
      metric: 0,
    });
    entries.push({
      code: 'L',
      destination: p.ip,
      mask: '255.255.255.255',
      cidr: 32,
      exitInterface: p.name,
      adminDistance: 0,
      metric: 0,
    });
  }

  // Static routes (S, AD=1)
  for (const sr of device.staticRoutes) {
    const cidr = maskToCidr(sr.mask);
    const net = networkOf(sr.destination, sr.mask);
    let resolvedExit: string | undefined = sr.exitInterface;
    if (resolvedExit) {
      const ok = logicalPorts.some((p) => p.name === resolvedExit);
      if (!ok) continue;
    } else if (sr.nextHop) {
      const conn = findConnectedPortForIp(sim, device, sr.nextHop);
      if (!conn) continue;
      resolvedExit = conn.name;
    } else {
      continue;
    }

    entries.push({
      code: 'S',
      destination: net,
      mask: sr.mask,
      cidr,
      nextHop: sr.nextHop,
      exitInterface: resolvedExit,
      adminDistance: sr.adminDistance ?? 1,
      metric: 0,
    });
  }

  // OSPF routes (O, AD=110)
  for (const oroute of device.ospfRoutes) {
    // Only add if exitInterface is currently up
    if (oroute.exitInterface) {
      const ok = logicalPorts.some((p) => p.name === oroute.exitInterface);
      if (!ok) continue;
    }
    entries.push({ ...oroute });
  }

  // Best route per (destination, cidr): lowest AD, then lowest metric
  const byPrefix = new Map<string, RibEntry>();
  for (const e of entries) {
    const key = `${e.destination}/${e.cidr}:${e.code === 'L' ? 'L' : 'R'}`;
    const prev = byPrefix.get(key);
    if (
      !prev ||
      e.adminDistance < prev.adminDistance ||
      (e.adminDistance === prev.adminDistance && e.metric < prev.metric)
    ) {
      byPrefix.set(key, e);
    }
  }

  // Also avoid OSPF overriding C or S for identical prefix (except L /32 stays separate)
  const finalByPrefix = new Map<string, RibEntry>();
  for (const e of byPrefix.values()) {
    const key = `${e.destination}/${e.cidr}`;
    const prev = finalByPrefix.get(key);
    if (!prev || e.adminDistance < prev.adminDistance) {
      finalByPrefix.set(key, e);
    } else if (e.adminDistance === prev.adminDistance && e.code === 'L') {
      // Keep Local /32 if distinct
      finalByPrefix.set(`${key}:L`, e);
    }
  }

  return Array.from(finalByPrefix.values()).sort((a, b) => {
    if (a.cidr !== b.cidr) return b.cidr - a.cidr;
    if (a.adminDistance !== b.adminDistance) return a.adminDistance - b.adminDistance;
    return ipCompare(a.destination, b.destination);
  });
}

export function longestPrefixMatch(rib: RibEntry[], dstIp: string): RibEntry | null {
  let best: RibEntry | null = null;
  for (const entry of rib) {
    if (matchesPrefix(dstIp, entry.destination, entry.mask)) {
      if (
        !best ||
        entry.cidr > best.cidr ||
        (entry.cidr === best.cidr && entry.adminDistance < best.adminDistance) ||
        (entry.cidr === best.cidr &&
          entry.adminDistance === best.adminDistance &&
          entry.metric < best.metric)
      ) {
        best = entry;
      }
    }
  }
  return best;
}

export function upsertArp(
  device: Device,
  ip: string,
  mac: string,
  interfaceName: string,
): void {
  const norm = mac.toLowerCase();
  const existing = device.arpTable.find((a) => a.ip === ip);
  if (existing) {
    existing.mac = norm;
    existing.interfaceName = interfaceName;
  } else {
    device.arpTable.push({
      ip,
      mac: norm,
      interfaceName,
      type: 'dynamic',
    });
  }
}

export function sendIpPacketFromDevice(
  sim: NetworkSimulator,
  device: Device,
  port: LogicalL3Port,
  nextHopIp: string,
  payload: SimPayload,
): void {
  const arp = device.arpTable.find((a) => a.ip === nextHopIp);
  if (arp) {
    const frame: SimFrame = {
      srcMac: port.mac,
      dstMac: arp.mac,
      vlanTag: port.vlanTag,
      payload,
      l2Hops: 0,
      visitedPoints: [],
    };
    sim.sendFrame(device.id, port.physicalPort, frame);
    return;
  }

  // Queue packet and send ARP request
  sim.enqueueArpPending(device.id, nextHopIp, (resolvedMac) => {
    const frame: SimFrame = {
      srcMac: port.mac,
      dstMac: resolvedMac,
      vlanTag: port.vlanTag,
      payload,
      l2Hops: 0,
      visitedPoints: [],
    };
    sim.sendFrame(device.id, port.physicalPort, frame);
  });

  const arpReq: SimFrame = {
    srcMac: port.mac,
    dstMac: 'ff:ff:ff:ff:ff:ff',
    vlanTag: port.vlanTag,
    payload: {
      kind: 'arp',
      op: 'request',
      senderIp: port.ip,
      senderMac: port.mac,
      targetIp: nextHopIp,
      targetMac: '00:00:00:00:00:00',
    },
    l2Hops: 0,
    visitedPoints: [],
  };
  sim.sendFrame(device.id, port.physicalPort, arpReq);
}

export function forwardRouterIpPayload(
  sim: NetworkSimulator,
  router: Device,
  payload: SimPayload,
  ingressPort?: LogicalL3Port,
): void {
  if (payload.kind !== 'icmp' && payload.kind !== 'dhcp') return;
  const dstIp = payload.dstIp;

  const rib = computeRib(sim, router);
  const route = longestPrefixMatch(rib, dstIp);
  const ports = getRouterLogicalPorts(sim, router);

  if (!route || !route.exitInterface) {
    if (payload.kind === 'icmp' && payload.type === 'echo-request' && ingressPort) {
      const replyRoute = longestPrefixMatch(rib, payload.srcIp);
      const replyOut =
        (replyRoute?.exitInterface
          ? ports.find((p) => p.name === replyRoute.exitInterface)
          : undefined) ?? ingressPort;
      sendIpPacketFromDevice(sim, router, replyOut, replyRoute?.nextHop ?? payload.srcIp, {
        kind: 'icmp',
        type: 'dest-unreachable',
        srcIp: ingressPort.ip,
        dstIp: payload.srcIp,
        ttl: 64,
        id: payload.id,
        seq: payload.seq,
        replyingHost: router.name,
      });
    }
    return;
  }

  const outPort = ports.find((p) => p.name === route.exitInterface);
  if (!outPort) return;

  // Decrement TTL when forwarding across L3
  if (payload.ttl <= 1) {
    if (payload.kind === 'icmp' && payload.type === 'echo-request' && ingressPort) {
      const replyRoute = longestPrefixMatch(rib, payload.srcIp);
      const replyOut =
        (replyRoute?.exitInterface
          ? ports.find((p) => p.name === replyRoute.exitInterface)
          : undefined) ?? ingressPort;
      sendIpPacketFromDevice(sim, router, replyOut, replyRoute?.nextHop ?? payload.srcIp, {
        kind: 'icmp',
        type: 'time-exceeded',
        srcIp: ingressPort.ip,
        dstIp: payload.srcIp,
        ttl: 64,
        id: payload.id,
        seq: payload.seq,
        replyingHost: router.name,
      });
    }
    return;
  }

  const nextPayload: SimPayload = {
    ...payload,
    ttl: payload.ttl - 1,
  };

  const nextHopIp = route.nextHop ?? dstIp;
  sendIpPacketFromDevice(sim, router, outPort, nextHopIp, nextPayload);
}

export function handleRouterFrame(
  sim: NetworkSimulator,
  router: Device,
  inPort: string,
  frame: SimFrame,
): void {
  const iface = router.interfaces[inPort];
  if (!iface || !iface.adminUp) return;

  const ports = getRouterLogicalPorts(sim, router);
  // Match logical port by physicalPort + vlanTag
  const logical = ports.find(
    (p) =>
      p.physicalPort === inPort &&
      (p.vlanTag === undefined ? frame.vlanTag === undefined : p.vlanTag === frame.vlanTag),
  );

  if (!logical) {
    sim.recordDrop(
      router.id,
      inPort,
      frame,
      frame.vlanTag !== undefined
        ? `No subinterface configured for 802.1Q VLAN ${frame.vlanTag}`
        : `Interface ${inPort} has no matching L3 address`,
    );
    return;
  }

  const dstMac = frame.dstMac.toLowerCase();
  if (dstMac !== logical.mac.toLowerCase() && !isBroadcastOrMulticastMac(dstMac)) {
    return;
  }

  const payload = frame.payload;
  if (payload.kind === 'arp') {
    upsertArp(router, payload.senderIp, payload.senderMac, logical.name);
    sim.flushArpPending(router.id, payload.senderIp, payload.senderMac);

    if (payload.op === 'request' && payload.targetIp === logical.ip) {
      const reply: SimFrame = {
        srcMac: logical.mac,
        dstMac: payload.senderMac,
        vlanTag: logical.vlanTag,
        payload: {
          kind: 'arp',
          op: 'reply',
          senderIp: logical.ip,
          senderMac: logical.mac,
          targetIp: payload.senderIp,
          targetMac: payload.senderMac,
        },
        l2Hops: 0,
        visitedPoints: [],
      };
      sim.sendFrame(router.id, logical.physicalPort, reply);
    }
    return;
  }

  if (payload.kind === 'dhcp') {
    // DHCP server or DHCP relay on router
    if (
      payload.dstIp === '255.255.255.255' ||
      payload.dstIp === broadcastOf(logical.ip, logical.mask) ||
      ports.some((p) => p.ip === payload.dstIp)
    ) {
      sim.handleRouterDhcp(router, logical, payload);
      return;
    }
    // Otherwise forward unicast DHCP reply/relay packet
    forwardRouterIpPayload(sim, router, payload, logical);
    return;
  }

  if (payload.kind === 'icmp') {
    // Check if destined to any of our own router IPs
    const ownPort = ports.find((p) => p.ip === payload.dstIp);
    if (ownPort) {
      if (payload.type === 'echo-request') {
        const replyRoute = longestPrefixMatch(computeRib(sim, router), payload.srcIp);
        const replyOut =
          (replyRoute?.exitInterface
            ? ports.find((p) => p.name === replyRoute.exitInterface)
            : undefined) ?? logical;
        const replyNextHop = replyRoute?.nextHop ?? payload.srcIp;
        sendIpPacketFromDevice(sim, router, replyOut, replyNextHop, {
          kind: 'icmp',
          type: 'echo-reply',
          srcIp: ownPort.ip,
          dstIp: payload.srcIp,
          ttl: 64,
          id: payload.id,
          seq: payload.seq,
          replyingHost: router.name,
        });
      } else {
        sim.notifyIcmpDelivery(router.id, payload);
      }
      return;
    }

    // Forward toward destination
    forwardRouterIpPayload(sim, router, payload, logical);
  }
}
