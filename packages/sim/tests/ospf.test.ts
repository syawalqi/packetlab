import { describe, expect, test } from 'bun:test';
import {
  NetworkSimulator,
  applyRunningConfig,
  computeRib,
  createDevice,
  createEmptyTopology,
  executePcCommand,
} from '../src/index';

describe('OSPFv2 RFC 2328 §10.3 Neighbor State Machine, SPF, and Failover', () => {
  test('Point-to-point with LSA requests: Down -> Init -> ExStart -> Exchange -> Loading -> Full (skips 2-Way)', () => {
    const topo = createEmptyTopology('ospf-p2p-loading', 'OSPF P2P Loading');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.links.push({
      id: 'l1',
      aDeviceId: 'r1',
      aPort: 'GigabitEthernet0/0',
      bDeviceId: 'r2',
      bPort: 'GigabitEthernet0/0',
    });

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
router ospf 1
 router-id 1.1.1.1
 network 10.0.12.0 0.0.0.3 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r2',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.2 255.255.255.252
 ip ospf network point-to-point
 no shutdown
router ospf 1
 router-id 2.2.2.2
 network 10.0.12.0 0.0.0.3 area 0
`,
    );

    const n1 = sim.state.devices['r1'].ospfNeighbors.find((n) => n.routerId === '2.2.2.2');
    expect(n1).toBeDefined();
    expect(n1?.state).toBe('Full');
    expect(n1?.transitions).toEqual(['Down', 'Init', 'ExStart', 'Exchange', 'Loading', 'Full']);
    expect(n1?.transitions).not.toContain('2-Way');
  });

  test('Point-to-point with empty LSR list at ExchangeDone: Down -> Init -> ExStart -> Exchange -> Full (skips 2-Way AND Loading)', () => {
    const topo = createEmptyTopology('ospf-p2p-no-loading', 'OSPF P2P Direct Full');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.links.push({
      id: 'l1',
      aDeviceId: 'r1',
      aPort: 'GigabitEthernet0/0',
      bDeviceId: 'r2',
      bPort: 'GigabitEthernet0/0',
    });

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'r2',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.2 255.255.255.252
 ip ospf network point-to-point
 no shutdown
router ospf 1
 router-id 2.2.2.2
 network 10.0.12.0 0.0.0.3 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
router ospf 1
 router-id 1.1.1.1
 network 10.0.12.0 0.0.0.3 area 0
`,
    );

    // R1 now holds R2's exact current Router LSA in its LSDB.
    // Re-form the adjacency from Down while R1's LSDB already has R2's current LSA:
    // at ExchangeDone the Link State Request list is empty, so R1 skips Loading -> Full.
    sim.state.devices['r1'].ospfNeighbors = [];
    sim.convergeRouting();

    const n1 = sim.state.devices['r1'].ospfNeighbors.find((n) => n.routerId === '2.2.2.2');
    expect(n1).toBeDefined();
    expect(n1?.state).toBe('Full');
    expect(n1?.lsrPending).toEqual([]);
    expect(n1?.transitions).toEqual(['Down', 'Init', 'ExStart', 'Exchange', 'Full']);
    expect(n1?.transitions).not.toContain('2-Way');
    expect(n1?.transitions).not.toContain('Loading');
  });

  test('Broadcast segment with 4 routers: DR & BDR reach Full with all peers, two DROthers remain at 2-Way with each other', () => {
    const topo = createEmptyTopology('ospf-bcast-4', 'OSPF Broadcast 4 Routers');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 250, 200);
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 200, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 300, 100);
    topo.devices['r4'] = createDevice('router', 'r4', 'R4', 400, 100);

    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'l2', aDeviceId: 'r2', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/2' },
      { id: 'l3', aDeviceId: 'r3', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/3' },
      { id: 'l4', aDeviceId: 'r4', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/4' },
    );

    const sim = new NetworkSimulator(topo);
    // R4 has highest RID 4.4.4.4 -> DR; R3 has 3.3.3.3 -> BDR; R1 (1.1.1.1) and R2 (2.2.2.2) -> DROther
    for (let i = 1; i <= 4; i++) {
      applyRunningConfig(
        sim,
        `r${i}`,
        `
interface GigabitEthernet0/0
 ip address 10.0.0.${i} 255.255.255.0
 ip ospf network broadcast
 no shutdown
router ospf 1
 router-id ${i}.${i}.${i}.${i}
 network 10.0.0.0 0.0.0.255 area 0
`,
      );
    }

    const r1Neighbors = sim.state.devices['r1'].ospfNeighbors;
    const r1ToR4 = r1Neighbors.find((n) => n.routerId === '4.4.4.4'); // DR
    const r1ToR3 = r1Neighbors.find((n) => n.routerId === '3.3.3.3'); // BDR
    const r1ToR2 = r1Neighbors.find((n) => n.routerId === '2.2.2.2'); // DROther

    expect(r1ToR4?.state).toBe('Full');
    expect(r1ToR4?.role).toBe('DR');
    expect(r1ToR3?.state).toBe('Full');
    expect(r1ToR3?.role).toBe('BDR');
    expect(r1ToR2?.state).toBe('2-Way');
    expect(r1ToR2?.role).toBe('DROther');
    expect(r1ToR2?.transitions).toEqual(['Down', 'Init', '2-Way']);

    const r2ToR1 = sim.state.devices['r2'].ospfNeighbors.find((n) => n.routerId === '1.1.1.1');
    expect(r2ToR1?.state).toBe('2-Way');
    expect(r2ToR1?.role).toBe('DROther');

    // DR (R4) must be Full with all 3 peers
    expect(sim.state.devices['r4'].ospfNeighbors).toHaveLength(3);
    expect(sim.state.devices['r4'].ospfNeighbors.every((n) => n.state === 'Full')).toBe(true);
  });

  test('OSPF SPF route installation and triangle link-down reconvergence', () => {
    const topo = createEmptyTopology('ospf-tri', 'OSPF Triangle');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 200, 250);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 50, 100);
    topo.devices['pc3'] = createDevice('pc', 'pc3', 'PC3', 200, 350);

    topo.links.push(
      { id: 'l1', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'r1', bPort: 'GigabitEthernet0/2' },
      { id: 'l2', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'r2', bPort: 'GigabitEthernet0/0' },
      { id: 'l3', aDeviceId: 'r2', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/1' },
      { id: 'l4', aDeviceId: 'r1', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/0' },
      { id: 'l5', aDeviceId: 'pc3', aPort: 'eth0', bDeviceId: 'r3', bPort: 'GigabitEthernet0/2' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/1
 ip address 10.0.13.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/2
 ip address 192.168.1.1 255.255.255.0
 no shutdown
router ospf 1
 router-id 1.1.1.1
 passive-interface GigabitEthernet0/2
 network 10.0.12.0 0.0.0.3 area 0
 network 10.0.13.0 0.0.0.3 area 0
 network 192.168.1.0 0.0.0.255 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r2',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.2 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/1
 ip address 10.0.23.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
router ospf 1
 router-id 2.2.2.2
 network 10.0.12.0 0.0.0.3 area 0
 network 10.0.23.0 0.0.0.3 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r3',
      `
interface GigabitEthernet0/0
 ip address 10.0.13.2 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/1
 ip address 10.0.23.2 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/2
 ip address 192.168.3.1 255.255.255.0
 no shutdown
router ospf 1
 router-id 3.3.3.3
 passive-interface GigabitEthernet0/2
 network 10.0.13.0 0.0.0.3 area 0
 network 10.0.23.0 0.0.0.3 area 0
 network 192.168.3.0 0.0.0.255 area 0
`,
    );

    executePcCommand(sim, 'pc1', 'ip 192.168.1.10 255.255.255.0 192.168.1.1');
    executePcCommand(sim, 'pc3', 'ip 192.168.3.10 255.255.255.0 192.168.3.1');

    // Direct R1 -> R3 is metric 2 (1+1), via R2 is 3
    const ribBefore = computeRib(sim, sim.state.devices['r1']);
    const routeBefore = ribBefore.find((r) => r.destination === '192.168.3.0');
    expect(routeBefore?.code).toBe('O');
    expect(routeBefore?.nextHop).toBe('10.0.13.2');

    const trBefore = sim.traceroute('pc1', '192.168.3.10', 8);
    expect(trBefore.hops).toEqual(['192.168.1.1', '10.0.13.2', '192.168.3.10']);

    // Shut down direct R1-R3 link and verify OSPF reconverges via R2!
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/1
 shutdown
`,
    );
    const ribAfter = computeRib(sim, sim.state.devices['r1']);
    const routeAfter = ribAfter.find((r) => r.destination === '192.168.3.0');
    expect(routeAfter?.code).toBe('O');
    expect(routeAfter?.nextHop).toBe('10.0.12.2');

    const trAfter = sim.traceroute('pc1', '192.168.3.10', 8);
    expect(trAfter.reached).toBe(true);
    expect(trAfter.hops).toEqual(['192.168.1.1', '10.0.12.2', '10.0.23.2', '192.168.3.10']);
  });
});
