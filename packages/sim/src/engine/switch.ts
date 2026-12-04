import type { Device, InterfaceState, SwitchportConfig } from '../model/types';
import { isBroadcastOrMulticastMac, type SimFrame } from './frames';
import type { NetworkSimulator } from './simulator';

export function isVlanAllowedOnTrunk(cfg: SwitchportConfig, vlanId: number): boolean {
  if (cfg.trunkAllowedVlans === 'all') return true;
  return cfg.trunkAllowedVlans.includes(vlanId);
}

/**
 * Determine the effective VLAN for an arriving frame on a switchport.
 * Returns null if the frame must be dropped (e.g. VLAN not allowed or doesn't exist).
 */
export function classifyIngressVlan(
  sw: Device,
  iface: InterfaceState,
  frame: SimFrame,
): number | null {
  const sp = iface.switchport;
  if (!sp) return null;

  let vlanId: number;
  if (sp.mode === 'access') {
    // Access ports reject tagged frames (unless tag matches access VLAN? Standard access drops tagged)
    if (frame.vlanTag !== undefined && frame.vlanTag !== sp.accessVlan) {
      return null;
    }
    vlanId = sp.accessVlan;
  } else {
    // Trunk port
    vlanId = frame.vlanTag !== undefined ? frame.vlanTag : sp.nativeVlan;
    if (!isVlanAllowedOnTrunk(sp, vlanId)) {
      return null;
    }
  }

  if (!sw.vlans[vlanId]) {
    return null;
  }
  return vlanId;
}

export function canPortCarryVlan(
  sw: Device,
  iface: InterfaceState,
  vlanId: number,
): boolean {
  const sp = iface.switchport;
  if (!sp || !sw.vlans[vlanId]) return false;
  if (sp.mode === 'access') {
    return sp.accessVlan === vlanId;
  }
  return isVlanAllowedOnTrunk(sp, vlanId);
}

export function egressVlanTag(sp: SwitchportConfig, vlanId: number): number | undefined {
  if (sp.mode === 'access') {
    return undefined;
  }
  // Trunk: native VLAN is sent untagged; all other allowed VLANs carry 802.1Q tag
  return vlanId === sp.nativeVlan ? undefined : vlanId;
}

export function learnMac(sw: Device, mac: string, vlan: number, port: string): void {
  const norm = mac.toLowerCase();
  if (isBroadcastOrMulticastMac(norm)) return;
  const existing = sw.macTable.find((e) => e.mac === norm && e.vlan === vlan);
  if (existing) {
    if (existing.type === 'dynamic') {
      existing.port = port;
    }
  } else {
    sw.macTable.push({
      mac: norm,
      vlan,
      port,
      type: 'dynamic',
    });
  }
}

export function handleSwitchFrame(
  sim: NetworkSimulator,
  sw: Device,
  inPort: string,
  frame: SimFrame,
): void {
  const inIface = sw.interfaces[inPort];
  if (!inIface || !inIface.adminUp || !inIface.switchport) return;

  const vlanId = classifyIngressVlan(sw, inIface, frame);
  if (vlanId === null) {
    sim.recordDrop(sw.id, inPort, frame, 'VLAN disallowed or undefined on ingress port');
    return;
  }

  const inPoint = `${sw.id}:${inPort}:${vlanId}`;
  if (frame.visitedPoints.includes(inPoint)) {
    sim.emitDiagnostic({
      code: 'L2_LOOP_DETECTED',
      message: `L2 loop detected on ${sw.name} port ${inPort} (VLAN ${vlanId})`,
      deviceId: sw.id,
      port: inPort,
      vlanId,
    });
    sim.recordDrop(sw.id, inPort, frame, 'L2 loop detected (revisited forwarding point)');
    return;
  }

  // Learn source MAC on ingress port & VLAN
  learnMac(sw, frame.srcMac, vlanId, inPort);

  // Check if destined to switch's own SVI MAC or broadcast (also notify SVI if present)
  const svi = sw.svis[vlanId];
  const dstLower = frame.dstMac.toLowerCase();
  const isBcast = isBroadcastOrMulticastMac(dstLower);
  const sviMatched =
    svi &&
    svi.adminUp &&
    svi.ipv4 &&
    (dstLower === svi.mac.toLowerCase() || isBcast);

  if (sviMatched && svi) {
    sim.handleSwitchSviPacket(sw, svi, frame);
    if (dstLower === svi.mac.toLowerCase()) {
      return; // Unicast strictly to switch SVI
    }
  }

  // Lookup destination MAC in MAC table for this VLAN
  let targetPorts: string[] = [];
  if (!isBcast) {
    const entry = sw.macTable.find((e) => e.mac === dstLower && e.vlan === vlanId);
    if (entry) {
      if (entry.port === inPort) {
        return; // Filtered: destination is on the same port it arrived on
      }
      const outIface = sw.interfaces[entry.port];
      if (
        outIface &&
        sim.getInterfaceLinkStatus(sw.id, entry.port).status === 'up' &&
        canPortCarryVlan(sw, outIface, vlanId)
      ) {
        targetPorts = [entry.port];
      }
    }
  }

  // Flood if broadcast/multicast or unknown unicast
  if (targetPorts.length === 0) {
    for (const [portName, outIface] of Object.entries(sw.interfaces)) {
      if (portName === inPort) continue;
      if (sim.getInterfaceLinkStatus(sw.id, portName).status !== 'up') continue;
      if (!canPortCarryVlan(sw, outIface, vlanId)) continue;
      targetPorts.push(portName);
    }
  }

  for (const outPort of targetPorts) {
    const outIface = sw.interfaces[outPort];
    if (!outIface?.switchport) continue;

    const outPoint = `${sw.id}:${outPort}:${vlanId}`;
    if (frame.visitedPoints.includes(outPoint)) {
      sim.emitDiagnostic({
        code: 'L2_LOOP_DETECTED',
        message: `L2 loop detected on ${sw.name} port ${outPort} (VLAN ${vlanId})`,
        deviceId: sw.id,
        port: outPort,
        vlanId,
      });
      sim.recordDrop(sw.id, outPort, frame, 'L2 loop detected (revisited egress forwarding point)');
      continue;
    }

    const outTag = egressVlanTag(outIface.switchport, vlanId);
    const outFrame: SimFrame = {
      srcMac: frame.srcMac,
      dstMac: frame.dstMac,
      vlanTag: outTag,
      payload: structuredClone(frame.payload),
      l2Hops: frame.l2Hops,
      visitedPoints: [...frame.visitedPoints, inPoint, outPoint],
    };

    sim.sendFrame(sw.id, outPort, outFrame);
  }
}
