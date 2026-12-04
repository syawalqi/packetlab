import { ipCompare, networkOf, wildcardMatch } from '../model/ip';
import type {
  Device,
  OspfNeighbor,
  OspfNeighborState,
  OspfRole,
  RibEntry,
  RouterLsa,
} from '../model/types';
import { getRouterLogicalPorts } from './router';
import { canPortCarryVlan } from './switch';
import type { NetworkSimulator } from './simulator';

export interface ActiveOspfInterface {
  deviceId: string;
  interfaceName: string; // physical or subinterface
  physicalPort: string;
  vlanTag?: number;
  ip: string;
  mask: string;
  area: number;
  networkType: 'point-to-point' | 'broadcast';
  priority: number;
  cost: number;
  passive: boolean;
}

export function getOspfRouterId(device: Device): string | null {
  if (!device.ospf) return null;
  if (device.ospf.routerId) return device.ospf.routerId;
  // Highest configured IPv4 address on any interface/subinterface
  const ips: string[] = [];
  for (const iface of Object.values(device.interfaces)) {
    if (iface.ipv4) ips.push(iface.ipv4.address);
    for (const sub of Object.values(iface.subinterfaces)) {
      if (sub.ipv4) ips.push(sub.ipv4.address);
    }
  }
  if (ips.length === 0) return null;
  ips.sort((a, b) => ipCompare(b, a));
  return ips[0];
}

export function getActiveOspfInterfaces(
  sim: NetworkSimulator,
  device: Device,
): ActiveOspfInterface[] {
  if (device.kind !== 'router' || !device.ospf) return [];
  const ospf = device.ospf;
  const ports = getRouterLogicalPorts(sim, device);
  const active: ActiveOspfInterface[] = [];

  for (const p of ports) {
    const matchedStmt = ospf.networks.find((n) =>
      wildcardMatch(p.ip, n.network, n.wildcard),
    );
    if (!matchedStmt) continue;
    const physIface = device.interfaces[p.physicalPort];
    if (!physIface) continue;
    const passive =
      ospf.passiveInterfaces.includes(p.name) ||
      ospf.passiveInterfaces.includes(p.physicalPort) ||
      Boolean(physIface.ospf.passive);

    active.push({
      deviceId: device.id,
      interfaceName: p.name,
      physicalPort: p.physicalPort,
      vlanTag: p.vlanTag,
      ip: p.ip,
      mask: p.mask,
      area: matchedStmt.area,
      networkType: physIface.ospf.networkType,
      priority: physIface.ospf.priority,
      cost: physIface.ospf.cost,
      passive,
    });
  }
  return active;
}

/**
 * BFS across connected links & L2 switches (honoring VLANs and trunks) to find
 * all active OSPF interfaces sharing the same L2 broadcast domain as `origin`.
 */
function findReachableOspfPeersOnSegment(
  sim: NetworkSimulator,
  origin: ActiveOspfInterface,
  allActiveByDevice: Map<string, ActiveOspfInterface[]>,
): ActiveOspfInterface[] {
  const peers: ActiveOspfInterface[] = [];
  const visitedSwitchPorts = new Set<string>();
  const queue: Array<{ deviceId: string; port: string; vlanTag?: number }> = [];

  const firstPeer = sim.getLinkPeer(origin.deviceId, origin.physicalPort);
  if (!firstPeer) return peers;
  queue.push({
    deviceId: firstPeer.deviceId,
    port: firstPeer.port,
    vlanTag: origin.vlanTag,
  });

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const dev = sim.state.devices[cur.deviceId];
    if (!dev) continue;
    if (sim.getInterfaceLinkStatus(cur.deviceId, cur.port).status !== 'up') continue;

    if (dev.kind === 'router') {
      if (cur.deviceId === origin.deviceId && cur.port === origin.physicalPort) continue;
      const devOspfs = allActiveByDevice.get(dev.id) ?? [];
      for (const candidate of devOspfs) {
        if (
          candidate.physicalPort === cur.port &&
          candidate.vlanTag === cur.vlanTag &&
          candidate.area === origin.area
        ) {
          peers.push(candidate);
        }
      }
      continue;
    }

    if (dev.kind === 'switch') {
      const inIface = dev.interfaces[cur.port];
      if (!inIface?.switchport) continue;
      const vlanId =
        inIface.switchport.mode === 'access'
          ? inIface.switchport.accessVlan
          : cur.vlanTag ?? inIface.switchport.nativeVlan;

      if (!canPortCarryVlan(dev, inIface, vlanId)) continue;
      const visitKey = `${dev.id}:${cur.port}:${vlanId}`;
      if (visitedSwitchPorts.has(visitKey)) continue;
      visitedSwitchPorts.add(visitKey);

      for (const [outPort, outIface] of Object.entries(dev.interfaces)) {
        if (outPort === cur.port) continue;
        if (sim.getInterfaceLinkStatus(dev.id, outPort).status !== 'up') continue;
        if (!canPortCarryVlan(dev, outIface, vlanId)) continue;
        const outTag =
          outIface.switchport?.mode === 'trunk' && vlanId !== outIface.switchport.nativeVlan
            ? vlanId
            : undefined;
        const nextLinkPeer = sim.getLinkPeer(dev.id, outPort);
        if (nextLinkPeer) {
          queue.push({
            deviceId: nextLinkPeer.deviceId,
            port: nextLinkPeer.port,
            vlanTag: outTag,
          });
        }
      }
    }
  }

  return peers;
}

function buildLocalRouterLsa(
  sim: NetworkSimulator,
  device: Device,
  routerId: string,
  activeIfaces: ActiveOspfInterface[],
  neighbors: OspfNeighbor[],
): RouterLsa {
  const prevSeq = device.ospfLsdb[routerId]?.seq ?? 0;
  const links: RouterLsa['links'] = [];
  const stubNetworks: RouterLsa['stubNetworks'] = [];

  for (const iface of activeIfaces) {
    stubNetworks.push({
      network: networkOf(iface.ip, iface.mask),
      mask: iface.mask,
      metric: iface.cost,
    });

    const fullNeighbors = neighbors.filter(
      (n) => n.interfaceName === iface.interfaceName && n.state === 'Full',
    );
    for (const n of fullNeighbors) {
      links.push({
        type: iface.networkType === 'point-to-point' ? 'router' : 'transit',
        id: n.routerId,
        data: iface.ip,
        metric: iface.cost,
      });
    }
  }

  // Also include passive / connected interfaces covered by router networks
  return {
    routerId,
    seq: prevSeq + 1,
    links,
    stubNetworks,
  };
}

function electDrBdr(
  participants: Array<{ routerId: string; priority: number }>,
): { dr?: string; bdr?: string } {
  const eligible = participants
    .filter((p) => p.priority > 0)
    .sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority;
      return ipCompare(b.routerId, a.routerId);
    });
  if (eligible.length === 0) return {};
  const dr = eligible[0].routerId;
  const bdr = eligible.length > 1 ? eligible[1].routerId : undefined;
  return { dr, bdr };
}

/**
 * Recompute OSPF adjacencies (RFC 2328 §10.3), LSDB synchronization, and SPF routes.
 *
 * Explicit RFC 2328 §10.3 rules modeled here:
 * 1. Down -> Init (HelloReceived)
 * 2. On 2-WayReceived in Init:
 *    - If adjacency should form (always on point-to-point; or self/peer is DR/BDR on broadcast):
 *      transition DIRECTLY Init -> ExStart (never enter 2-Way!).
 *    - Else (DROther <-> DROther on broadcast):
 *      transition Init -> 2-Way and stop at 2-Way.
 * 3. ExStart -> Exchange.
 * 4. On ExchangeDone:
 *    - Check LSR list (missing/stale peer LSAs in local LSDB):
 *      - If LSR non-empty: Exchange -> Loading -> Full.
 *      - If LSR empty (peer LSA already present at current sequence in local LSDB):
 *        transition DIRECTLY Exchange -> Full (skip Loading!).
 */
export function convergeOspf(sim: NetworkSimulator): void {
  const routers = Object.values(sim.state.devices).filter((d) => d.kind === 'router');
  const routerIds = new Map<string, string>();
  const activeByDevice = new Map<string, ActiveOspfInterface[]>();

  for (const r of routers) {
    const rid = getOspfRouterId(r);
    if (rid && r.ospf) {
      routerIds.set(r.id, rid);
      activeByDevice.set(r.id, getActiveOspfInterfaces(sim, r));
    } else {
      r.ospfNeighbors = [];
      r.ospfRoutes = [];
    }
  }

  // First pass: discover peers per router & compute DR/BDR + transitions
  interface PendingAdj {
    router: Device;
    selfRid: string;
    selfIface: ActiveOspfInterface;
    peer: ActiveOspfInterface;
    peerRid: string;
    role: OspfRole;
    shouldFormAdj: boolean;
  }

  const allPendingByRouter = new Map<string, PendingAdj[]>();

  for (const r of routers) {
    const selfRid = routerIds.get(r.id);
    if (!selfRid || !r.ospf) continue;

    const myIfaces = activeByDevice.get(r.id) ?? [];
    const pendingList: PendingAdj[] = [];

    for (const selfIface of myIfaces) {
      if (selfIface.passive) continue;
      const peers = findReachableOspfPeersOnSegment(sim, selfIface, activeByDevice);

      // Determine segment DR/BDR if broadcast
      let drRid: string | undefined;
      let bdrRid: string | undefined;
      if (selfIface.networkType === 'broadcast') {
        const participants: Array<{ routerId: string; priority: number }> = [
          { routerId: selfRid, priority: selfIface.priority },
        ];
        for (const p of peers) {
          if (p.passive) continue;
          const pRid = routerIds.get(p.deviceId);
          if (pRid) participants.push({ routerId: pRid, priority: p.priority });
        }
        const elec = electDrBdr(participants);
        drRid = elec.dr;
        bdrRid = elec.bdr;
      }

      for (const peer of peers) {
        if (peer.passive) continue;
        // Must share matching networkType or still verify compatibility; allow matching or P2P
        const peerRid = routerIds.get(peer.deviceId);
        if (!peerRid) continue;

        let role: OspfRole = 'P2P';
        let shouldFormAdj = true;

        if (selfIface.networkType === 'broadcast') {
          if (peerRid === drRid) role = 'DR';
          else if (peerRid === bdrRid) role = 'BDR';
          else role = 'DROther';

          const selfIsDrOrBdr = selfRid === drRid || selfRid === bdrRid;
          const peerIsDrOrBdr = peerRid === drRid || peerRid === bdrRid;
          shouldFormAdj = selfIsDrOrBdr || peerIsDrOrBdr;
        }

        pendingList.push({
          router: r,
          selfRid,
          selfIface,
          peer,
          peerRid,
          role,
          shouldFormAdj,
        });
      }
    }
    allPendingByRouter.set(r.id, pendingList);
  }

  // Generate tentative Router LSAs for every OSPF router (to compare against local LSDB during Exchange)
  const currentNetworkLsas = new Map<string, RouterLsa>();
  for (const r of routers) {
    const rid = routerIds.get(r.id);
    if (!rid || !r.ospf) continue;
    const myIfaces = activeByDevice.get(r.id) ?? [];
    const pending = allPendingByRouter.get(r.id) ?? [];
    const links: RouterLsa['links'] = [];
    const stubNetworks: RouterLsa['stubNetworks'] = [];

    for (const iface of myIfaces) {
      stubNetworks.push({
        network: networkOf(iface.ip, iface.mask),
        mask: iface.mask,
        metric: iface.cost,
      });
      for (const p of pending) {
        if (p.selfIface.interfaceName === iface.interfaceName && p.shouldFormAdj) {
          links.push({
            type: iface.networkType === 'point-to-point' ? 'router' : 'transit',
            id: p.peerRid,
            data: iface.ip,
            metric: iface.cost,
          });
        }
      }
    }

    const prevOwn = r.ospfLsdb[rid];
    const contentChanged =
      !prevOwn ||
      JSON.stringify(prevOwn.links) !== JSON.stringify(links) ||
      JSON.stringify(prevOwn.stubNetworks) !== JSON.stringify(stubNetworks);

    currentNetworkLsas.set(rid, {
      routerId: rid,
      seq: prevOwn ? (contentChanged ? prevOwn.seq + 1 : prevOwn.seq) : 1,
      links,
      stubNetworks,
    });
  }

  // Second pass: run RFC 2328 §10.3 state machine for each neighbor
  for (const r of routers) {
    const rid = routerIds.get(r.id);
    if (!rid || !r.ospf) continue;

    const prevMap = new Map<string, OspfNeighbor>();
    for (const old of r.ospfNeighbors) {
      prevMap.set(`${old.interfaceName}:${old.routerId}`, old);
    }

    const pending = allPendingByRouter.get(r.id) ?? [];
    const nextNeighbors: OspfNeighbor[] = [];

    // Ensure own Router LSA is up to date in local LSDB
    const ownLsa = currentNetworkLsas.get(rid);
    if (ownLsa) {
      r.ospfLsdb[rid] = structuredClone(ownLsa);
    }

    for (const item of pending) {
      const key = `${item.selfIface.interfaceName}:${item.peerRid}`;
      const existing = prevMap.get(key);

      // Check if already Full and peer LSA hasn't changed
      const expectedTargetState: OspfNeighborState = item.shouldFormAdj ? 'Full' : '2-Way';
      if (
        existing &&
        existing.state === expectedTargetState &&
        existing.role === item.role &&
        existing.peerIp === item.peer.ip
      ) {
        // Still sync any missing LSAs into local LSDB
        if (item.shouldFormAdj) {
          for (const [lsaRid, lsa] of currentNetworkLsas.entries()) {
            const local = r.ospfLsdb[lsaRid];
            if (!local || local.seq < lsa.seq) {
              r.ospfLsdb[lsaRid] = structuredClone(lsa);
            }
          }
        }
        nextNeighbors.push(existing);
        continue;
      }

      // Trace RFC 2328 §10.3 state transitions from Down
      const transitions: OspfNeighborState[] = ['Down', 'Init'];

      if (!item.shouldFormAdj) {
        // DROther <-> DROther on broadcast: stop at 2-Way
        transitions.push('2-Way');
        nextNeighbors.push({
          routerId: item.peerRid,
          interfaceName: item.selfIface.interfaceName,
          peerIp: item.peer.ip,
          peerDeviceId: item.peer.deviceId,
          peerInterfaceName: item.peer.interfaceName,
          state: '2-Way',
          role: item.role,
          priority: item.peer.priority,
          transitions,
          lsrPending: [],
        });
        continue;
      }

      // Adjacency should form: 2-WayReceived event transitions Init -> ExStart directly!
      transitions.push('ExStart', 'Exchange');

      // Compare LSDB to determine whether Link State Request list is non-empty
      const lsrPending: string[] = [];
      for (const [lsaRid, lsa] of currentNetworkLsas.entries()) {
        if (lsaRid === rid) continue;
        const local = r.ospfLsdb[lsaRid];
        if (!local || local.seq < lsa.seq) {
          lsrPending.push(lsaRid);
        }
      }

      if (lsrPending.length > 0) {
        transitions.push('Loading');
        for (const lsaRid of lsrPending) {
          const lsa = currentNetworkLsas.get(lsaRid);
          if (lsa) r.ospfLsdb[lsaRid] = structuredClone(lsa);
        }
      }

      transitions.push('Full');
      nextNeighbors.push({
        routerId: item.peerRid,
        interfaceName: item.selfIface.interfaceName,
        peerIp: item.peer.ip,
        peerDeviceId: item.peer.deviceId,
        peerInterfaceName: item.peer.interfaceName,
        state: 'Full',
        role: item.role,
        priority: item.peer.priority,
        transitions,
        lsrPending,
        master: ipCompare(rid, item.peerRid) > 0,
      });
    }

    r.ospfNeighbors = nextNeighbors;
  }

  // Third pass: synchronize full LSDB across transitive Full adjacencies and run Dijkstra SPF
  let changed = true;
  let guard = 0;
  while (changed && guard < 16) {
    changed = false;
    guard++;
    for (const r of routers) {
      for (const n of r.ospfNeighbors) {
        if (n.state !== 'Full') continue;
        const peerDev = sim.state.devices[n.peerDeviceId];
        if (!peerDev) continue;
        for (const [lsaRid, lsa] of Object.entries(peerDev.ospfLsdb)) {
          const local = r.ospfLsdb[lsaRid];
          if (!local || local.seq < lsa.seq) {
            r.ospfLsdb[lsaRid] = structuredClone(lsa);
            changed = true;
          }
        }
      }
    }
  }

  for (const r of routers) {
    const rid = routerIds.get(r.id);
    if (!rid || !r.ospf) continue;
    r.ospfRoutes = computeOspfSpfRoutes(r, rid);
  }
}

function computeOspfSpfRoutes(router: Device, selfRid: string): RibEntry[] {
  const routes: RibEntry[] = [];
  const lsdb = router.ospfLsdb;
  if (!lsdb[selfRid]) return routes;

  // Dijkstra shortest-path tree
  const dist = new Map<string, number>();
  const firstHop = new Map<string, { nextHop: string; exitInterface: string }>();
  const visited = new Set<string>();

  dist.set(selfRid, 0);

  // Direct full neighbors map for next-hop resolution
  const directFull = new Map<string, OspfNeighbor[]>();
  for (const n of router.ospfNeighbors) {
    if (n.state !== 'Full') continue;
    const arr = directFull.get(n.routerId) ?? [];
    arr.push(n);
    directFull.set(n.routerId, arr);
  }

  while (true) {
    let currentRid: string | null = null;
    let bestCost = Infinity;
    for (const [rid, cost] of dist.entries()) {
      if (!visited.has(rid) && cost < bestCost) {
        bestCost = cost;
        currentRid = rid;
      }
    }
    if (!currentRid) break;
    visited.add(currentRid);

    const lsa = lsdb[currentRid];
    if (!lsa) continue;

    for (const link of lsa.links) {
      const peerRid = link.id;
      if (!lsdb[peerRid]) continue;
      // Verify bidirectional adjacency in LSDB
      const reverseOk = lsdb[peerRid].links.some((l) => l.id === currentRid);
      if (!reverseOk) continue;

      const candCost = bestCost + link.metric;
      const prevCost = dist.get(peerRid) ?? Infinity;
      if (candCost < prevCost) {
        dist.set(peerRid, candCost);
        if (currentRid === selfRid) {
          const direct = directFull.get(peerRid)?.[0];
          if (direct) {
            firstHop.set(peerRid, {
              nextHop: direct.peerIp,
              exitInterface: direct.interfaceName,
            });
          }
        } else {
          const hop = firstHop.get(currentRid);
          if (hop) firstHop.set(peerRid, hop);
        }
      }
    }
  }

  // Install stub networks from reachable routers
  const bestByPrefix = new Map<string, RibEntry>();
  for (const [rid, rCost] of dist.entries()) {
    if (rid === selfRid) continue;
    const hop = firstHop.get(rid);
    const lsa = lsdb[rid];
    if (!hop || !lsa) continue;

    for (const stub of lsa.stubNetworks) {
      // Calculate CIDR
      let bits = 0;
      const parts = stub.mask.split('.').map(Number);
      for (const p of parts) {
        let v = p;
        while (v > 0) {
          bits += v & 1;
          v >>>= 1;
        }
      }
      const totalMetric = rCost + stub.metric;
      const key = `${stub.network}/${bits}`;
      const prev = bestByPrefix.get(key);
      if (!prev || totalMetric < prev.metric) {
        bestByPrefix.set(key, {
          code: 'O',
          destination: stub.network,
          mask: stub.mask,
          cidr: bits,
          nextHop: hop.nextHop,
          exitInterface: hop.exitInterface,
          adminDistance: 110,
          metric: totalMetric,
        });
      }
    }
  }

  return Array.from(bestByPrefix.values());
}
