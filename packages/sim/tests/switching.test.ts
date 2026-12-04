import { describe, expect, test } from 'bun:test';
import {
  NetworkSimulator,
  applyRunningConfig,
  createDevice,
  createEmptyTopology,
  executePcCommand,
  gradeTopology,
  type LabTask,
} from '../src/index';

function buildTwoSwitchVlanTopo() {
  const topo = createEmptyTopology('vlan-test', 'VLAN Trunk Test');
  topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
  topo.devices['sw2'] = createDevice('switch', 'sw2', 'SW2', 300, 100);
  topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 50, 250);
  topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 150, 250);
  topo.devices['pc3'] = createDevice('pc', 'pc3', 'PC3', 250, 250);
  topo.devices['pc4'] = createDevice('pc', 'pc4', 'PC4', 350, 250);

  topo.links.push(
    { id: 'l1', aDeviceId: 'sw1', aPort: 'GigabitEthernet0/1', bDeviceId: 'sw2', bPort: 'GigabitEthernet0/1' },
    { id: 'l2', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
    { id: 'l3', aDeviceId: 'pc2', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/2' },
    { id: 'l4', aDeviceId: 'pc3', aPort: 'eth0', bDeviceId: 'sw2', bPort: 'FastEthernet0/1' },
    { id: 'l5', aDeviceId: 'pc4', aPort: 'eth0', bDeviceId: 'sw2', bPort: 'FastEthernet0/2' },
  );

  const sim = new NetworkSimulator(topo);
  const swCfg = `
vlan 10
 name SALES
vlan 20
 name ENG
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 10
interface FastEthernet0/2
 switchport mode access
 switchport access vlan 20
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk allowed vlan 10,20
`;
  applyRunningConfig(sim, 'sw1', swCfg);
  applyRunningConfig(sim, 'sw2', swCfg);

  // Give PC1 & PC3 IPs in 192.168.10.0/24; PC2 & PC4 in 192.168.10.0/24 (same subnet!)
  // Using same subnet highlights that L2 VLAN isolation (not L3 subnetting) stops PC1 -> PC2/PC4!
  executePcCommand(sim, 'pc1', 'ip 192.168.10.11 255.255.255.0');
  executePcCommand(sim, 'pc2', 'ip 192.168.10.21 255.255.255.0');
  executePcCommand(sim, 'pc3', 'ip 192.168.10.12 255.255.255.0');
  executePcCommand(sim, 'pc4', 'ip 192.168.10.22 255.255.255.0');
  return sim;
}

describe('L2 Switching, VLAN Trunking, Link State, and Safety Guards', () => {
  test('MAC learning + per-VLAN trunking + paired VLAN isolation (both VLAN 10 and VLAN 20 required)', () => {
    const sim = buildTwoSwitchVlanTopo();

    const task: LabTask = {
      title: 'VLAN Trunking & Isolation',
      description: 'Verify VLAN 10 & 20 across trunk and isolation between VLANs',
      objectives: [],
      hints: [],
      checks: [
        {
          id: 'v10-across',
          description: 'VLAN 10 PC1 -> PC3 succeeds across trunk',
          type: 'ping_succeeds',
          fromDevice: 'pc1',
          targetIp: '192.168.10.12',
        },
        {
          id: 'v20-across',
          description: 'VLAN 20 PC2 -> PC4 succeeds across trunk',
          type: 'ping_succeeds',
          fromDevice: 'pc2',
          targetIp: '192.168.10.22',
        },
        {
          id: 'cross-iso',
          description: 'Cross-VLAN PC1 (VLAN 10) -> PC2 (VLAN 20) is isolated',
          type: 'ping_fails',
          fromDevice: 'pc1',
          targetIp: '192.168.10.21',
        },
      ],
    };

    const fullPass = gradeTopology(sim, task, 1);
    expect(fullPass.passed).toBe(true);
    expect(fullPass.percentage).toBe(100);

    // Verify MAC learning occurred on live ping
    const livePing = sim.ping('pc1', '192.168.10.12', 2);
    expect(livePing.success).toBe(true);
    expect(sim.state.devices['sw1'].macTable.some((m) => m.vlan === 10 && m.port === 'FastEthernet0/1')).toBe(true);

    // Remove ONLY VLAN 20 from SW1 trunk: VLAN 10 still passes and cross-VLAN still fails,
    // yet the rubric MUST FAIL because VLAN 20 across the trunk is broken!
    applyRunningConfig(
      sim,
      'sw1',
      `
interface GigabitEthernet0/1
 switchport trunk allowed vlan 10
`,
    );
    const brokenV20 = gradeTopology(sim, task, 2);
    expect(brokenV20.passed).toBe(false);
    expect(brokenV20.checks.find((c) => c.id === 'v10-across')?.passed).toBe(true);
    expect(brokenV20.checks.find((c) => c.id === 'v20-across')?.passed).toBe(false);
    expect(brokenV20.checks.find((c) => c.id === 'cross-iso')?.passed).toBe(true);
  });

  test('L1/L2 link status is up/up for unaddressed switchports and Router-on-a-Stick parent interfaces', () => {
    const topo = createEmptyTopology('link-state', 'Link State Check');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 300, 100);
    topo.links.push({
      id: 'l1',
      aDeviceId: 'r1',
      aPort: 'GigabitEthernet0/0',
      bDeviceId: 'sw1',
      bPort: 'GigabitEthernet0/1',
    });

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/0
 no shutdown
interface GigabitEthernet0/0.10
 encapsulation dot1Q 10
 ip address 10.10.10.1 255.255.255.0
`,
    );
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 10
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk allowed vlan 10
`,
    );

    // Neither SW1 Gi0/1 nor R1 Gi0/0 has an IP address, yet both are up/up!
    expect(sim.getInterfaceLinkStatus('sw1', 'GigabitEthernet0/1')).toEqual({
      status: 'up',
      lineProtocol: 'up',
    });
    expect(sim.getInterfaceLinkStatus('r1', 'GigabitEthernet0/0')).toEqual({
      status: 'up',
      lineProtocol: 'up',
    });
    expect(sim.getInterfaceLinkStatus('r1', 'GigabitEthernet0/0.10')).toEqual({
      status: 'up',
      lineProtocol: 'up',
    });
  });

  test('L2 loop safety: broadcast in 2-switch redundant loop triggers L2_LOOP_DETECTED without hanging', () => {
    const topo = createEmptyTopology('l2-loop', 'L2 Loop');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    topo.devices['sw2'] = createDevice('switch', 'sw2', 'SW2', 300, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 250);

    // Redundant loop between SW1 and SW2 (2 links in VLAN 1, no STP)
    topo.links.push(
      { id: 'l1', aDeviceId: 'sw1', aPort: 'GigabitEthernet0/1', bDeviceId: 'sw2', bPort: 'GigabitEthernet0/1' },
      { id: 'l2', aDeviceId: 'sw1', aPort: 'GigabitEthernet0/2', bDeviceId: 'sw2', bPort: 'GigabitEthernet0/2' },
      { id: 'l3', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
    );

    const sim = new NetworkSimulator(topo);
    executePcCommand(sim, 'pc1', 'ip 192.168.1.10 255.255.255.0');

    // Ping an unallocated IP so PC1 broadcasts ARP across the redundant loop
    const res = sim.ping('pc1', '192.168.1.99', 1);
    expect(res.success).toBe(false);
    expect(res.diagnostics.some((d) => d.code === 'L2_LOOP_DETECTED')).toBe(true);
    // Simulator must remain responsive after loop termination
    expect(sim.getInterfaceLinkStatus('sw1', 'GigabitEthernet0/1').status).toBe('up');
  });

  test('Loop-free long chain hitting maxFrameHops emits FRAME_HOP_LIMIT_EXCEEDED, never L2_LOOP_DETECTED', () => {
    const topo = createEmptyTopology('long-chain', 'Loop-free Chain');
    for (let i = 1; i <= 5; i++) {
      topo.devices[`sw${i}`] = createDevice('switch', `sw${i}`, `SW${i}`, i * 100, 100);
    }
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 50, 250);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 550, 250);
    topo.links.push(
      { id: 'c0', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'c1', aDeviceId: 'sw1', aPort: 'GigabitEthernet0/1', bDeviceId: 'sw2', bPort: 'GigabitEthernet0/1' },
      { id: 'c2', aDeviceId: 'sw2', aPort: 'GigabitEthernet0/2', bDeviceId: 'sw3', bPort: 'GigabitEthernet0/1' },
      { id: 'c3', aDeviceId: 'sw3', aPort: 'GigabitEthernet0/2', bDeviceId: 'sw4', bPort: 'GigabitEthernet0/1' },
      { id: 'c4', aDeviceId: 'sw4', aPort: 'GigabitEthernet0/2', bDeviceId: 'sw5', bPort: 'GigabitEthernet0/1' },
      { id: 'c5', aDeviceId: 'pc2', aPort: 'eth0', bDeviceId: 'sw5', bPort: 'FastEthernet0/1' },
    );

    const sim = new NetworkSimulator(topo, { maxFrameHops: 3 });
    executePcCommand(sim, 'pc1', 'ip 10.0.0.1 255.255.255.0');
    executePcCommand(sim, 'pc2', 'ip 10.0.0.2 255.255.255.0');

    const res = sim.ping('pc1', '10.0.0.2', 1);
    expect(res.success).toBe(false);
    expect(res.diagnostics.some((d) => d.code === 'FRAME_HOP_LIMIT_EXCEEDED')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'L2_LOOP_DETECTED')).toBe(false);
  });

  test('Loop-free busy run exhausting maxEventsPerRun emits EVENT_LIMIT_EXCEEDED, never L2_LOOP_DETECTED', () => {
    const topo = createEmptyTopology('busy-run', 'Busy Loop-free Run');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 200);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 200, 200);
    topo.devices['pc3'] = createDevice('pc', 'pc3', 'PC3', 300, 200);
    topo.devices['pc4'] = createDevice('pc', 'pc4', 'PC4', 400, 200);
    topo.links.push(
      { id: 'b1', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'b2', aDeviceId: 'pc2', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/2' },
      { id: 'b3', aDeviceId: 'pc3', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/3' },
      { id: 'b4', aDeviceId: 'pc4', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/4' },
    );

    const sim = new NetworkSimulator(topo, { maxEventsPerRun: 2 });
    executePcCommand(sim, 'pc1', 'ip 10.0.0.1 255.255.255.0');
    executePcCommand(sim, 'pc2', 'ip 10.0.0.2 255.255.255.0');

    const res = sim.ping('pc1', '10.0.0.2', 1);
    expect(res.diagnostics.some((d) => d.code === 'EVENT_LIMIT_EXCEEDED')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'L2_LOOP_DETECTED')).toBe(false);
  });
});
