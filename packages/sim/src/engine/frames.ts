import type { PacketTraceEvent } from '../model/types';

export type SimPayload =
  | {
      kind: 'arp';
      op: 'request' | 'reply';
      senderIp: string;
      senderMac: string;
      targetIp: string;
      targetMac: string;
    }
  | {
      kind: 'icmp';
      srcIp: string;
      dstIp: string;
      ttl: number;
      type: 'echo-request' | 'echo-reply' | 'time-exceeded' | 'dest-unreachable';
      id: number;
      seq: number;
      replyingHost?: string;
    }
  | {
      kind: 'dhcp';
      op: 'discover' | 'offer' | 'request' | 'ack';
      xid: number;
      clientMac: string;
      clientIp: string;
      yiaddr: string;
      mask?: string;
      router?: string;
      dns?: string;
      giaddr?: string;
      serverIp?: string;
      srcIp: string;
      dstIp: string;
      ttl: number;
      relayed?: boolean;
    }
  | {
      kind: 'raw';
      protocol: 'ETH' | 'OSPF';
      summary: string;
      srcIp?: string;
      dstIp?: string;
      ttl?: number;
    };

export interface SimFrame {
  srcMac: string;
  dstMac: string;
  vlanTag?: number;
  payload: SimPayload;
  l2Hops: number;
  visitedPoints: string[];
}

export function payloadProtocol(payload: SimPayload): PacketTraceEvent['protocol'] {
  switch (payload.kind) {
    case 'arp':
      return 'ARP';
    case 'icmp':
      return 'ICMP';
    case 'dhcp':
      return 'DHCP';
    case 'raw':
      return payload.protocol;
  }
}

export function payloadSummary(payload: SimPayload, vlanTag?: number): string {
  const tag = vlanTag !== undefined ? ` [802.1Q VLAN ${vlanTag}]` : '';
  switch (payload.kind) {
    case 'arp':
      return payload.op === 'request'
        ? `ARP Who has ${payload.targetIp}? Tell ${payload.senderIp}${tag}`
        : `ARP ${payload.senderIp} is at ${payload.senderMac}${tag}`;
    case 'icmp':
      if (payload.type === 'echo-request') {
        return `ICMP Echo Request ${payload.srcIp} -> ${payload.dstIp} (ttl=${payload.ttl}, seq=${payload.seq})${tag}`;
      }
      if (payload.type === 'echo-reply') {
        return `ICMP Echo Reply ${payload.srcIp} -> ${payload.dstIp} (ttl=${payload.ttl}, seq=${payload.seq})${tag}`;
      }
      if (payload.type === 'time-exceeded') {
        return `ICMP Time Exceeded from ${payload.srcIp} -> ${payload.dstIp}${tag}`;
      }
      return `ICMP Dest Unreachable from ${payload.srcIp} -> ${payload.dstIp}${tag}`;
    case 'dhcp':
      return `DHCP ${payload.op.toUpperCase()} ${payload.srcIp} -> ${payload.dstIp}${payload.yiaddr ? ` (yiaddr=${payload.yiaddr})` : ''}${tag}`;
    case 'raw':
      return `${payload.summary}${tag}`;
  }
}

export function isBroadcastOrMulticastMac(mac: string): boolean {
  const lower = mac.toLowerCase();
  return lower === 'ff:ff:ff:ff:ff:ff' || lower.startsWith('01:00:5e:') || lower.startsWith('33:33:');
}
