import type {
  Device,
  InterfaceLinkStatus,
  PacketTraceEvent,
  ProbeResult,
  SimDiagnostic,
  SviState,
  TopologyState,
} from '../model/types';
import { createEmptyTopology } from '../model/defaults';
import { handleRouterDhcpPacket } from './dhcp';
import { payloadProtocol, payloadSummary, type SimFrame, type SimPayload } from './frames';
import { convergeOspf } from './ospf';
import {
  executeDhcpRenew,
  executePing,
  executeTraceroute,
  handlePcFrame,
  handleSwitchSviFrame,
} from './pc';
import { handleRouterFrame, type LogicalL3Port } from './router';
import { canPortCarryVlan, handleSwitchFrame } from './switch';

interface QueuedDelivery {
  fromDeviceId: string;
  fromPort: string;
  toDeviceId: string;
  toPort: string;
  frame: SimFrame;
}

export interface SimulatorOptions {
  maxEventsPerRun?: number;
  maxFrameHops?: number;
}

export class NetworkSimulator {
  public state: TopologyState;
  public maxEventsPerRun: number;
  public maxFrameHops: number;

  private queue: QueuedDelivery[] = [];
  private activeTrace: PacketTraceEvent[] = [];
  private activeDiagnostics: SimDiagnostic[] = [];
  private traceSeq = 0;
  private timeMs = 0;

  private arpPending = new Map<string, Array<(mac: string) => void>>();
  private icmpInbox = new Map<string, Array<Extract<SimPayload, { kind: 'icmp' }>>>();
  private dhcpInbox = new Map<string, Array<Extract<SimPayload, { kind: 'dhcp' }>>>();

  constructor(state?: TopologyState, opts?: SimulatorOptions) {
    this.state = state ? structuredClone(state) : createEmptyTopology();
    this.maxEventsPerRun = opts?.maxEventsPerRun ?? 2000;
    this.maxFrameHops = opts?.maxFrameHops ?? 32;
  }

  public clone(opts?: SimulatorOptions): NetworkSimulator {
    return new NetworkSimulator(structuredClone(this.state), {
      maxEventsPerRun: opts?.maxEventsPerRun ?? this.maxEventsPerRun,
      maxFrameHops: opts?.maxFrameHops ?? this.maxFrameHops,
    });
  }

  public findDevice(idOrName: string): Device | undefined {
    if (this.state.devices[idOrName]) return this.state.devices[idOrName];
    const lower = idOrName.toLowerCase();
    return Object.values(this.state.devices).find(
      (d) => d.name.toLowerCase() === lower || d.id.toLowerCase() === lower,
    );
  }

  public getLinkPeer(
    deviceId: string,
    portName: string,
  ): { deviceId: string; port: string; linkId: string } | null {
    for (const link of this.state.links) {
      if (link.aDeviceId === deviceId && link.aPort === portName) {
        return { deviceId: link.bDeviceId, port: link.bPort, linkId: link.id };
      }
      if (link.bDeviceId === deviceId && link.bPort === portName) {
        return { deviceId: link.aDeviceId, port: link.aPort, linkId: link.id };
      }
    }
    return null;
  }

  /**
   * L1/L2 interface link status.
   *
   * NOTE: Link state is strictly Layer 1/Layer 2. An unaddressed L2 switchport
   * or Router-on-a-Stick parent interface with `no shutdown` and a live peer
   * is `up/up` regardless of whether an IPv4 address is configured.
   */
  public getInterfaceLinkStatus(
    deviceId: string,
    portOrSubif: string,
  ): InterfaceLinkStatus {
    const dev = this.state.devices[deviceId];
    if (!dev) return { status: 'down', lineProtocol: 'down' };

    // SVI check (e.g. Vlan10)
    const sviMatch = /^vlan(\d+)$/i.exec(portOrSubif);
    if (sviMatch && dev.kind === 'switch') {
      const vlanId = Number(sviMatch[1]);
      const svi = dev.svis[vlanId];
      if (!svi || !svi.adminUp) {
        return { status: 'admin-down', lineProtocol: 'down' };
      }
      if (!dev.vlans[vlanId]) {
        return { status: 'up', lineProtocol: 'down' };
      }
      const hasUpPort = Object.entries(dev.interfaces).some(
        ([pName, iface]) =>
          this.getInterfaceLinkStatus(deviceId, pName).status === 'up' &&
          canPortCarryVlan(dev, iface, vlanId),
      );
      return hasUpPort
        ? { status: 'up', lineProtocol: 'up' }
        : { status: 'up', lineProtocol: 'down' };
    }

    // Subinterface check (e.g. GigabitEthernet0/0.10)
    const dotIdx = portOrSubif.indexOf('.');
    if (dotIdx > 0) {
      const parentName = portOrSubif.slice(0, dotIdx);
      const subId = Number(portOrSubif.slice(dotIdx + 1));
      const parentIface = dev.interfaces[parentName];
      const sub = parentIface?.subinterfaces[subId];
      if (!parentIface || !sub) {
        return { status: 'down', lineProtocol: 'down' };
      }
      if (!sub.adminUp || !parentIface.adminUp) {
        return { status: 'admin-down', lineProtocol: 'down' };
      }
      const parentStatus = this.getInterfaceLinkStatus(deviceId, parentName);
      if (parentStatus.status !== 'up') {
        return parentStatus;
      }
      if (sub.dot1qVlan === undefined) {
        return { status: 'up', lineProtocol: 'down' };
      }
      return { status: 'up', lineProtocol: 'up' };
    }

    const iface = dev.interfaces[portOrSubif];
    if (!iface) return { status: 'down', lineProtocol: 'down' };
    if (!iface.adminUp) {
      return { status: 'admin-down', lineProtocol: 'down' };
    }

    const peer = this.getLinkPeer(deviceId, portOrSubif);
    if (!peer) {
      return { status: 'down', lineProtocol: 'down' };
    }
    const peerDev = this.state.devices[peer.deviceId];
    const peerIface = peerDev?.interfaces[peer.port];
    if (!peerIface || !peerIface.adminUp) {
      return { status: 'down', lineProtocol: 'down' };
    }

    return { status: 'up', lineProtocol: 'up' };
  }

  public beginRun(): void {
    this.queue = [];
    this.activeTrace = [];
    this.activeDiagnostics = [];
    this.traceSeq = 0;
    this.timeMs = 0;
    this.arpPending.clear();
  }

  public endRun(): { trace: PacketTraceEvent[]; diagnostics: SimDiagnostic[] } {
    return {
      trace: [...this.activeTrace],
      diagnostics: [...this.activeDiagnostics],
    };
  }

  public emitDiagnostic(diag: SimDiagnostic): void {
    // Avoid spamming identical diagnostic entries in a single run
    const exists = this.activeDiagnostics.some(
      (d) =>
        d.code === diag.code &&
        d.deviceId === diag.deviceId &&
        d.port === diag.port &&
        d.vlanId === diag.vlanId,
    );
    if (!exists) {
      this.activeDiagnostics.push(diag);
    }
  }

  public recordDrop(
    deviceId: string,
    port: string,
    frame: SimFrame,
    reason: string,
  ): void {
    this.activeTrace.push({
      seq: ++this.traceSeq,
      timeMs: this.timeMs,
      protocol: payloadProtocol(frame.payload),
      summary: payloadSummary(frame.payload, frame.vlanTag),
      fromDeviceId: deviceId,
      fromPort: port,
      toDeviceId: deviceId,
      toPort: port,
      vlanId: frame.vlanTag,
      srcIp: 'srcIp' in frame.payload ? frame.payload.srcIp : undefined,
      dstIp: 'dstIp' in frame.payload ? frame.payload.dstIp : undefined,
      dropped: true,
      dropReason: reason,
    });
  }

  public sendFrame(fromDeviceId: string, fromPort: string, frame: SimFrame): void {
    if (this.getInterfaceLinkStatus(fromDeviceId, fromPort).status !== 'up') {
      return;
    }

    if (frame.l2Hops >= this.maxFrameHops) {
      this.emitDiagnostic({
        code: 'FRAME_HOP_LIMIT_EXCEEDED',
        message: `Frame dropped on ${fromDeviceId}:${fromPort} after reaching maxFrameHops (${this.maxFrameHops})`,
        deviceId: fromDeviceId,
        port: fromPort,
        vlanId: frame.vlanTag,
      });
      this.recordDrop(
        fromDeviceId,
        fromPort,
        frame,
        `Frame hop limit exceeded (${this.maxFrameHops})`,
      );
      return;
    }

    const peer = this.getLinkPeer(fromDeviceId, fromPort);
    if (!peer) return;

    this.timeMs += 1;
    this.activeTrace.push({
      seq: ++this.traceSeq,
      timeMs: this.timeMs,
      protocol: payloadProtocol(frame.payload),
      summary: payloadSummary(frame.payload, frame.vlanTag),
      fromDeviceId,
      fromPort,
      toDeviceId: peer.deviceId,
      toPort: peer.port,
      vlanId: frame.vlanTag,
      srcIp: 'srcIp' in frame.payload ? frame.payload.srcIp : undefined,
      dstIp: 'dstIp' in frame.payload ? frame.payload.dstIp : undefined,
    });

    this.queue.push({
      fromDeviceId,
      fromPort,
      toDeviceId: peer.deviceId,
      toPort: peer.port,
      frame: {
        ...frame,
        l2Hops: frame.l2Hops + 1,
        visitedPoints: [...frame.visitedPoints],
      },
    });
  }

  /**
   * Inject an arbitrary L2 frame into a device port (useful for L2 loop and forwarding tests).
   */
  public injectFrameOnPort(deviceId: string, port: string, frame: SimFrame): void {
    const dev = this.state.devices[deviceId];
    if (!dev) return;
    if (dev.kind === 'switch') {
      handleSwitchFrame(this, dev, port, frame);
    } else if (dev.kind === 'router') {
      handleRouterFrame(this, dev, port, frame);
    } else {
      handlePcFrame(this, dev, port, frame);
    }
  }

  public runUntilIdle(): void {
    let processed = 0;
    while (this.queue.length > 0) {
      if (processed >= this.maxEventsPerRun) {
        this.queue = [];
        this.emitDiagnostic({
          code: 'EVENT_LIMIT_EXCEEDED',
          message: `Simulation stopped after exhausting event budget (${this.maxEventsPerRun})`,
        });
        break;
      }

      const ev = this.queue.shift()!;
      processed++;

      const dev = this.state.devices[ev.toDeviceId];
      if (!dev) continue;
      if (this.getInterfaceLinkStatus(ev.toDeviceId, ev.toPort).status !== 'up') {
        continue;
      }

      if (dev.kind === 'switch') {
        handleSwitchFrame(this, dev, ev.toPort, ev.frame);
      } else if (dev.kind === 'router') {
        handleRouterFrame(this, dev, ev.toPort, ev.frame);
      } else {
        handlePcFrame(this, dev, ev.toPort, ev.frame);
      }
    }
  }

  public enqueueArpPending(
    deviceId: string,
    targetIp: string,
    cb: (mac: string) => void,
  ): void {
    const key = `${deviceId}:${targetIp}`;
    const arr = this.arpPending.get(key) ?? [];
    arr.push(cb);
    this.arpPending.set(key, arr);
  }

  public flushArpPending(deviceId: string, ip: string, mac: string): void {
    const key = `${deviceId}:${ip}`;
    const arr = this.arpPending.get(key);
    if (!arr || arr.length === 0) return;
    this.arpPending.delete(key);
    for (const cb of arr) {
      cb(mac);
    }
  }

  public clearIcmpInbox(deviceId: string): void {
    this.icmpInbox.delete(deviceId);
  }

  public notifyIcmpDelivery(
    deviceId: string,
    payload: Extract<SimPayload, { kind: 'icmp' }>,
  ): void {
    const arr = this.icmpInbox.get(deviceId) ?? [];
    arr.push(payload);
    this.icmpInbox.set(deviceId, arr);
  }

  public drainIcmpInbox(deviceId: string): Array<Extract<SimPayload, { kind: 'icmp' }>> {
    const arr = this.icmpInbox.get(deviceId) ?? [];
    this.icmpInbox.delete(deviceId);
    return arr;
  }

  public clearDhcpInbox(deviceId: string): void {
    this.dhcpInbox.delete(deviceId);
  }

  public notifyDhcpReply(
    deviceId: string,
    payload: Extract<SimPayload, { kind: 'dhcp' }>,
  ): void {
    const arr = this.dhcpInbox.get(deviceId) ?? [];
    arr.push(payload);
    this.dhcpInbox.set(deviceId, arr);
  }

  public drainDhcpInbox(deviceId: string): Array<Extract<SimPayload, { kind: 'dhcp' }>> {
    const arr = this.dhcpInbox.get(deviceId) ?? [];
    this.dhcpInbox.delete(deviceId);
    return arr;
  }

  public handleRouterDhcp(
    router: Device,
    logicalPort: LogicalL3Port,
    payload: Extract<SimPayload, { kind: 'dhcp' }>,
  ): void {
    handleRouterDhcpPacket(this, router, logicalPort, payload);
  }

  public handleSwitchSviPacket(sw: Device, svi: SviState, frame: SimFrame): void {
    handleSwitchSviFrame(this, sw, svi, frame);
  }

  public convergeRouting(): void {
    convergeOspf(this);
  }

  public ping(srcDeviceId: string, targetIp: string, count = 4) {
    return executePing(this, srcDeviceId, targetIp, count);
  }

  public traceroute(srcDeviceId: string, targetIp: string, maxHops = 16) {
    return executeTraceroute(this, srcDeviceId, targetIp, maxHops);
  }

  public dhcpRenew(pcDeviceId: string) {
    return executeDhcpRenew(this, pcDeviceId);
  }

  public runProbe(
    kind: 'ping' | 'traceroute' | 'dhcp_renew',
    fromDevice: string,
    targetIp?: string,
    sourceRevision = 0,
    isolated = false,
  ): ProbeResult {
    const dev = this.findDevice(fromDevice);
    if (!dev) {
      return {
        kind,
        success: false,
        sourceRevision,
        isolated,
        summary: `Unknown device ${fromDevice}`,
        trace: [],
        diagnostics: [],
      };
    }

    if (kind === 'ping') {
      if (!targetIp) {
        return {
          kind,
          success: false,
          sourceRevision,
          isolated,
          summary: 'targetIp is required for ping probe',
          trace: [],
          diagnostics: [],
        };
      }
      const res = this.ping(dev.id, targetIp, 4);
      return {
        kind,
        success: res.success,
        sourceRevision,
        isolated,
        summary: res.lines.join('\n'),
        trace: res.trace,
        diagnostics: res.diagnostics,
      };
    }

    if (kind === 'traceroute') {
      if (!targetIp) {
        return {
          kind,
          success: false,
          sourceRevision,
          isolated,
          summary: 'targetIp is required for traceroute probe',
          trace: [],
          diagnostics: [],
        };
      }
      const res = this.traceroute(dev.id, targetIp, 16);
      return {
        kind,
        success: res.reached,
        sourceRevision,
        isolated,
        summary: res.lines.join('\n'),
        hops: res.hops,
        trace: res.trace,
        diagnostics: res.diagnostics,
      };
    }

    const res = this.dhcpRenew(dev.id);
    return {
      kind,
      success: res.success,
      sourceRevision,
      isolated,
      summary: res.lines.join('\n'),
      assignedIp: res.ip,
      assignedMask: res.mask,
      assignedGateway: res.gateway,
      trace: res.trace,
      diagnostics: res.diagnostics,
    };
  }
}
