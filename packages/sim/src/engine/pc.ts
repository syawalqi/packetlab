import { isSameSubnet } from '../model/ip';
import type { Device, PacketTraceEvent, SimDiagnostic, SviState } from '../model/types';
import { isBroadcastOrMulticastMac, type SimFrame, type SimPayload } from './frames';
import {
  computeRib,
  getRouterLogicalPorts,
  longestPrefixMatch,
  sendIpPacketFromDevice,
  upsertArp,
} from './router';
import type { NetworkSimulator } from './simulator';

export interface HostL3Endpoint {
  portName: string; // 'eth0' on PC, or 'Vlan10' on Switch
  physicalPort?: string; // 'eth0' on PC
  vlanTag?: number;
  mac: string;
  ip: string;
  mask: string;
  gateway?: string;
}

export function getPcEndpoint(sim: NetworkSimulator, pc: Device): HostL3Endpoint | null {
  if (pc.kind !== 'pc') return null;
  const eth = pc.interfaces['eth0'];
  if (!eth || !eth.ipv4) return null;
  if (sim.getInterfaceLinkStatus(pc.id, 'eth0').status !== 'up') return null;
  return {
    portName: 'eth0',
    physicalPort: 'eth0',
    mac: eth.mac,
    ip: eth.ipv4.address,
    mask: eth.ipv4.mask,
    gateway: pc.defaultGateway,
  };
}

function sendFromPc(
  sim: NetworkSimulator,
  pc: Device,
  ep: HostL3Endpoint,
  nextHopIp: string,
  payload: SimPayload,
): void {
  const arp = pc.arpTable.find((a) => a.ip === nextHopIp);
  if (arp) {
    sim.sendFrame(pc.id, 'eth0', {
      srcMac: ep.mac,
      dstMac: arp.mac,
      payload,
      l2Hops: 0,
      visitedPoints: [],
    });
    return;
  }

  sim.enqueueArpPending(pc.id, nextHopIp, (resolvedMac) => {
    sim.sendFrame(pc.id, 'eth0', {
      srcMac: ep.mac,
      dstMac: resolvedMac,
      payload,
      l2Hops: 0,
      visitedPoints: [],
    });
  });

  sim.sendFrame(pc.id, 'eth0', {
    srcMac: ep.mac,
    dstMac: 'ff:ff:ff:ff:ff:ff',
    payload: {
      kind: 'arp',
      op: 'request',
      senderIp: ep.ip,
      senderMac: ep.mac,
      targetIp: nextHopIp,
      targetMac: '00:00:00:00:00:00',
    },
    l2Hops: 0,
    visitedPoints: [],
  });
}

export function handlePcFrame(
  sim: NetworkSimulator,
  pc: Device,
  inPort: string,
  frame: SimFrame,
): void {
  const iface = pc.interfaces[inPort];
  if (!iface || !iface.adminUp) return;

  // Untagged frames only on PC NIC
  if (frame.vlanTag !== undefined) return;

  const dstMac = frame.dstMac.toLowerCase();
  if (dstMac !== iface.mac.toLowerCase() && !isBroadcastOrMulticastMac(dstMac)) {
    return;
  }

  const payload = frame.payload;

  if (payload.kind === 'dhcp') {
    if (payload.clientMac.toLowerCase() === iface.mac.toLowerCase()) {
      sim.notifyDhcpReply(pc.id, payload);
    }
    return;
  }

  const ep = getPcEndpoint(sim, pc);
  if (!ep) return;

  if (payload.kind === 'arp') {
    upsertArp(pc, payload.senderIp, payload.senderMac, inPort);
    sim.flushArpPending(pc.id, payload.senderIp, payload.senderMac);

    if (payload.op === 'request' && payload.targetIp === ep.ip) {
      sim.sendFrame(pc.id, inPort, {
        srcMac: ep.mac,
        dstMac: payload.senderMac,
        payload: {
          kind: 'arp',
          op: 'reply',
          senderIp: ep.ip,
          senderMac: ep.mac,
          targetIp: payload.senderIp,
          targetMac: payload.senderMac,
        },
        l2Hops: 0,
        visitedPoints: [],
      });
    }
    return;
  }

  if (payload.kind === 'icmp') {
    if (payload.dstIp !== ep.ip) return;
    if (payload.type === 'echo-request') {
      const nextHop = isSameSubnet(ep.ip, payload.srcIp, ep.mask)
        ? payload.srcIp
        : ep.gateway;
      if (!nextHop) return;
      sendFromPc(sim, pc, ep, nextHop, {
        kind: 'icmp',
        type: 'echo-reply',
        srcIp: ep.ip,
        dstIp: payload.srcIp,
        ttl: 64,
        id: payload.id,
        seq: payload.seq,
        replyingHost: pc.name,
      });
    } else {
      sim.notifyIcmpDelivery(pc.id, payload);
    }
  }
}

export function handleSwitchSviFrame(
  sim: NetworkSimulator,
  sw: Device,
  svi: SviState,
  frame: SimFrame,
): void {
  if (!svi.adminUp || !svi.ipv4) return;
  const payload = frame.payload;

  if (payload.kind === 'arp') {
    upsertArp(sw, payload.senderIp, payload.senderMac, svi.name);
    if (payload.op === 'request' && payload.targetIp === svi.ipv4.address) {
      // Reply out all ports carrying this VLAN (or learned port)
      const learned = sw.macTable.find(
        (m) => m.mac === payload.senderMac.toLowerCase() && m.vlan === svi.vlanId,
      );
      if (learned) {
        const outIface = sw.interfaces[learned.port];
        if (outIface?.switchport) {
          const tag =
            outIface.switchport.mode === 'trunk' &&
            svi.vlanId !== outIface.switchport.nativeVlan
              ? svi.vlanId
              : undefined;
          sim.sendFrame(sw.id, learned.port, {
            srcMac: svi.mac,
            dstMac: payload.senderMac,
            vlanTag: tag,
            payload: {
              kind: 'arp',
              op: 'reply',
              senderIp: svi.ipv4.address,
              senderMac: svi.mac,
              targetIp: payload.senderIp,
              targetMac: payload.senderMac,
            },
            l2Hops: 0,
            visitedPoints: [],
          });
        }
      }
    }
    return;
  }

  if (payload.kind === 'icmp' && payload.dstIp === svi.ipv4.address) {
    if (payload.type === 'echo-request') {
      const targetIp = isSameSubnet(svi.ipv4.address, payload.srcIp, svi.ipv4.mask)
        ? payload.srcIp
        : sw.defaultGateway;
      if (!targetIp) return;
      const arp = sw.arpTable.find((a) => a.ip === targetIp);
      if (!arp) return;
      const learned = sw.macTable.find(
        (m) => m.mac === arp.mac.toLowerCase() && m.vlan === svi.vlanId,
      );
      if (!learned) return;
      const outIface = sw.interfaces[learned.port];
      if (!outIface?.switchport) return;
      const tag =
        outIface.switchport.mode === 'trunk' &&
        svi.vlanId !== outIface.switchport.nativeVlan
          ? svi.vlanId
          : undefined;
      sim.sendFrame(sw.id, learned.port, {
        srcMac: svi.mac,
        dstMac: arp.mac,
        vlanTag: tag,
        payload: {
          kind: 'icmp',
          type: 'echo-reply',
          srcIp: svi.ipv4.address,
          dstIp: payload.srcIp,
          ttl: 64,
          id: payload.id,
          seq: payload.seq,
          replyingHost: sw.name,
        },
        l2Hops: 0,
        visitedPoints: [],
      });
    } else {
      sim.notifyIcmpDelivery(sw.id, payload);
    }
  }
}

export interface PingRunResult {
  success: boolean;
  sent: number;
  received: number;
  lossPercent: number;
  lines: string[];
  trace: PacketTraceEvent[];
  diagnostics: SimDiagnostic[];
}

export function executePing(
  sim: NetworkSimulator,
  srcDeviceId: string,
  targetIp: string,
  count = 4,
): PingRunResult {
  const srcDev = sim.state.devices[srcDeviceId];
  if (!srcDev) {
    return {
      success: false,
      sent: 0,
      received: 0,
      lossPercent: 100,
      lines: [`% Unknown device ${srcDeviceId}`],
      trace: [],
      diagnostics: [],
    };
  }

  sim.beginRun();
  const lines: string[] = [];
  let received = 0;

  if (srcDev.kind === 'pc') {
    const ep = getPcEndpoint(sim, srcDev);
    if (!ep) {
      return {
        success: false,
        sent: 0,
        received: 0,
        lossPercent: 100,
        lines: ['% Interface eth0 is down or has no IP address configured.'],
        trace: [],
        diagnostics: [],
      };
    }

    const nextHop = isSameSubnet(ep.ip, targetIp, ep.mask) ? targetIp : ep.gateway;
    if (!nextHop) {
      return {
        success: false,
        sent: count,
        received: 0,
        lossPercent: 100,
        lines: [`Pinging ${targetIp} with 32 bytes of data:`, '% No default gateway configured for remote destination.'],
        trace: [],
        diagnostics: [],
      };
    }

    lines.push(`Pinging ${targetIp} from ${ep.ip}:`);
    for (let seq = 1; seq <= count; seq++) {
      sim.clearIcmpInbox(srcDeviceId);
      sendFromPc(sim, srcDev, ep, nextHop, {
        kind: 'icmp',
        type: 'echo-request',
        srcIp: ep.ip,
        dstIp: targetIp,
        ttl: 64,
        id: 1,
        seq,
      });
      sim.runUntilIdle();
      const replies = sim.drainIcmpInbox(srcDeviceId);
      const ok = replies.find((r) => r.type === 'echo-reply' && r.seq === seq);
      const unreach = replies.find((r) => r.type === 'dest-unreachable' && r.seq === seq);
      if (ok) {
        received++;
        lines.push(`Reply from ${ok.srcIp}: bytes=32 time=1ms TTL=${ok.ttl}`);
      } else if (unreach) {
        lines.push(`Reply from ${unreach.srcIp}: Destination host unreachable.`);
      } else {
        lines.push('Request timed out.');
      }
    }
  } else if (srcDev.kind === 'router') {
    const rib = computeRib(sim, srcDev);
    const route = longestPrefixMatch(rib, targetIp);
    const ports = getRouterLogicalPorts(sim, srcDev);
    const outPort = route?.exitInterface
      ? ports.find((p) => p.name === route.exitInterface)
      : undefined;

    if (!route || !outPort) {
      return {
        success: false,
        sent: count,
        received: 0,
        lossPercent: 100,
        lines: [
          `Type escape sequence to abort.`,
          `Sending ${count}, 100-byte ICMP Echos to ${targetIp}, timeout is 2 seconds:`,
          '.'.repeat(count),
          `Success rate is 0 percent (0/${count})`,
        ],
        trace: [],
        diagnostics: [],
      };
    }

    let symbols = '';
    for (let seq = 1; seq <= count; seq++) {
      sim.clearIcmpInbox(srcDeviceId);
      sendIpPacketFromDevice(sim, srcDev, outPort, route.nextHop ?? targetIp, {
        kind: 'icmp',
        type: 'echo-request',
        srcIp: outPort.ip,
        dstIp: targetIp,
        ttl: 64,
        id: 1,
        seq,
      });
      sim.runUntilIdle();
      const replies = sim.drainIcmpInbox(srcDeviceId);
      const ok = replies.find((r) => r.type === 'echo-reply' && r.seq === seq);
      if (ok) {
        received++;
        symbols += '!';
      } else {
        symbols += '.';
      }
    }
    const pct = Math.round((received / count) * 100);
    lines.push(
      `Type escape sequence to abort.`,
      `Sending ${count}, 100-byte ICMP Echos to ${targetIp}, timeout is 2 seconds:`,
      symbols,
      `Success rate is ${pct} percent (${received}/${count})`,
    );
  } else {
    lines.push('% Ping from switch CLI requires configured SVI (not yet implemented for L2-only switch).');
  }

  const end = sim.endRun();
  return {
    success: received > 0,
    sent: count,
    received,
    lossPercent: count > 0 ? Math.round(((count - received) / count) * 100) : 100,
    lines,
    trace: end.trace,
    diagnostics: end.diagnostics,
  };
}

export interface TracerouteRunResult {
  reached: boolean;
  hops: string[];
  lines: string[];
  trace: PacketTraceEvent[];
  diagnostics: SimDiagnostic[];
}

export function executeTraceroute(
  sim: NetworkSimulator,
  srcDeviceId: string,
  targetIp: string,
  maxHops = 16,
): TracerouteRunResult {
  const srcDev = sim.state.devices[srcDeviceId];
  if (!srcDev || srcDev.kind !== 'pc') {
    // Support router traceroute too via same logic if needed, start with PC + Router
    if (srcDev?.kind === 'router') {
      return executeRouterTraceroute(sim, srcDev, targetIp, maxHops);
    }
    return {
      reached: false,
      hops: [],
      lines: ['% Traceroute not supported on this device.'],
      trace: [],
      diagnostics: [],
    };
  }

  const ep = getPcEndpoint(sim, srcDev);
  if (!ep) {
    return {
      reached: false,
      hops: [],
      lines: ['% Interface eth0 is down or has no IP address configured.'],
      trace: [],
      diagnostics: [],
    };
  }

  const nextHop = isSameSubnet(ep.ip, targetIp, ep.mask) ? targetIp : ep.gateway;
  if (!nextHop) {
    return {
      reached: false,
      hops: [],
      lines: ['% No default gateway configured for remote destination.'],
      trace: [],
      diagnostics: [],
    };
  }

  sim.beginRun();
  const hops: string[] = [];
  const lines: string[] = [`Tracing route to ${targetIp} over a maximum of ${maxHops} hops:`];
  let reached = false;

  for (let ttl = 1; ttl <= maxHops; ttl++) {
    sim.clearIcmpInbox(srcDeviceId);
    sendFromPc(sim, srcDev, ep, nextHop, {
      kind: 'icmp',
      type: 'echo-request',
      srcIp: ep.ip,
      dstIp: targetIp,
      ttl,
      id: 2,
      seq: ttl,
    });
    sim.runUntilIdle();
    const replies = sim.drainIcmpInbox(srcDeviceId);
    const exceeded = replies.find((r) => r.type === 'time-exceeded' && r.seq === ttl);
    const echoReply = replies.find((r) => r.type === 'echo-reply' && r.seq === ttl);
    const unreach = replies.find((r) => r.type === 'dest-unreachable' && r.seq === ttl);

    if (echoReply) {
      hops.push(echoReply.srcIp);
      lines.push(`  ${ttl}    1 ms    ${echoReply.srcIp}${echoReply.replyingHost ? ` (${echoReply.replyingHost})` : ''}`);
      reached = true;
      break;
    } else if (exceeded) {
      hops.push(exceeded.srcIp);
      lines.push(`  ${ttl}    1 ms    ${exceeded.srcIp}${exceeded.replyingHost ? ` (${exceeded.replyingHost})` : ''}`);
    } else if (unreach) {
      hops.push(unreach.srcIp);
      lines.push(`  ${ttl}    ${unreach.srcIp} reports: Destination host unreachable.`);
      break;
    } else {
      hops.push('*');
      lines.push(`  ${ttl}     *        Request timed out.`);
    }
  }

  if (reached) {
    lines.push('Trace complete.');
  }
  const end = sim.endRun();
  return {
    reached,
    hops,
    lines,
    trace: end.trace,
    diagnostics: end.diagnostics,
  };
}

function executeRouterTraceroute(
  sim: NetworkSimulator,
  router: Device,
  targetIp: string,
  maxHops: number,
): TracerouteRunResult {
  const rib = computeRib(sim, router);
  const route = longestPrefixMatch(rib, targetIp);
  const ports = getRouterLogicalPorts(sim, router);
  const outPort = route?.exitInterface
    ? ports.find((p) => p.name === route.exitInterface)
    : undefined;

  if (!route || !outPort) {
    return {
      reached: false,
      hops: [],
      lines: ['% No route to host.'],
      trace: [],
      diagnostics: [],
    };
  }

  sim.beginRun();
  const hops: string[] = [];
  const lines: string[] = [`Tracing the route to ${targetIp}`];
  let reached = false;

  for (let ttl = 1; ttl <= maxHops; ttl++) {
    sim.clearIcmpInbox(router.id);
    sendIpPacketFromDevice(sim, router, outPort, route.nextHop ?? targetIp, {
      kind: 'icmp',
      type: 'echo-request',
      srcIp: outPort.ip,
      dstIp: targetIp,
      ttl,
      id: 2,
      seq: ttl,
    });
    sim.runUntilIdle();
    const replies = sim.drainIcmpInbox(router.id);
    const exceeded = replies.find((r) => r.type === 'time-exceeded' && r.seq === ttl);
    const echoReply = replies.find((r) => r.type === 'echo-reply' && r.seq === ttl);

    if (echoReply) {
      hops.push(echoReply.srcIp);
      lines.push(`  ${ttl} ${echoReply.srcIp} 1 msec`);
      reached = true;
      break;
    } else if (exceeded) {
      hops.push(exceeded.srcIp);
      lines.push(`  ${ttl} ${exceeded.srcIp} 1 msec`);
    } else {
      hops.push('*');
      lines.push(`  ${ttl} *`);
    }
  }

  const end = sim.endRun();
  return { reached, hops, lines, trace: end.trace, diagnostics: end.diagnostics };
}

export interface DhcpRenewResult {
  success: boolean;
  ip?: string;
  mask?: string;
  gateway?: string;
  dns?: string;
  lines: string[];
  trace: PacketTraceEvent[];
  diagnostics: SimDiagnostic[];
}

export function executeDhcpRenew(
  sim: NetworkSimulator,
  pcDeviceId: string,
): DhcpRenewResult {
  const pc = sim.state.devices[pcDeviceId];
  if (!pc || pc.kind !== 'pc') {
    return {
      success: false,
      lines: ['% DHCP client is only supported on PC devices.'],
      trace: [],
      diagnostics: [],
    };
  }
  const eth = pc.interfaces['eth0'];
  if (!eth || sim.getInterfaceLinkStatus(pc.id, 'eth0').status !== 'up') {
    return {
      success: false,
      lines: ['% Interface eth0 is down.'],
      trace: [],
      diagnostics: [],
    };
  }

  eth.dhcpClient = true;
  sim.beginRun();
  sim.clearDhcpInbox(pc.id);

  const xid = Math.floor(Math.random() * 0xffff) + 1;
  // Step 1: DHCP Discover
  sim.sendFrame(pc.id, 'eth0', {
    srcMac: eth.mac,
    dstMac: 'ff:ff:ff:ff:ff:ff',
    payload: {
      kind: 'dhcp',
      op: 'discover',
      xid,
      clientMac: eth.mac,
      clientIp: '0.0.0.0',
      yiaddr: '0.0.0.0',
      srcIp: '0.0.0.0',
      dstIp: '255.255.255.255',
      ttl: 64,
    },
    l2Hops: 0,
    visitedPoints: [],
  });
  sim.runUntilIdle();

  const offers = sim.drainDhcpInbox(pc.id);
  const offer = offers.find((o) => o.op === 'offer' && o.xid === xid);
  if (!offer || !offer.yiaddr || !offer.mask) {
    const end = sim.endRun();
    return {
      success: false,
      lines: ['DHCP Discover timed out — no DHCP server responded.'],
      trace: end.trace,
      diagnostics: end.diagnostics,
    };
  }

  // Step 2: DHCP Request
  sim.sendFrame(pc.id, 'eth0', {
    srcMac: eth.mac,
    dstMac: 'ff:ff:ff:ff:ff:ff',
    payload: {
      kind: 'dhcp',
      op: 'request',
      xid,
      clientMac: eth.mac,
      clientIp: '0.0.0.0',
      yiaddr: offer.yiaddr,
      serverIp: offer.serverIp,
      srcIp: '0.0.0.0',
      dstIp: '255.255.255.255',
      ttl: 64,
    },
    l2Hops: 0,
    visitedPoints: [],
  });
  sim.runUntilIdle();

  const acks = sim.drainDhcpInbox(pc.id);
  const ack = acks.find((a) => a.op === 'ack' && a.xid === xid);
  const end = sim.endRun();

  if (!ack || !ack.yiaddr || !ack.mask) {
    return {
      success: false,
      lines: ['DHCP Request failed — no ACK received.'],
      trace: end.trace,
      diagnostics: end.diagnostics,
    };
  }

  eth.ipv4 = { address: ack.yiaddr, mask: ack.mask };
  pc.defaultGateway = ack.router;
  pc.arpTable = []; // Fresh lease

  return {
    success: true,
    ip: ack.yiaddr,
    mask: ack.mask,
    gateway: ack.router,
    dns: ack.dns,
    lines: [
      `DHCPv4 lease acquired:`,
      `  IP Address . . . . : ${ack.yiaddr}`,
      `  Subnet Mask  . . . : ${ack.mask}`,
      `  Default Gateway  . : ${ack.router ?? 'none'}`,
      ...(ack.dns ? [`  DNS Server . . . . : ${ack.dns}`] : []),
    ],
    trace: end.trace,
    diagnostics: end.diagnostics,
  };
}
