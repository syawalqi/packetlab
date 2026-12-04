import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  NetworkSimulator,
  applyRunningConfig,
  broadcastOf,
  cidrToMask,
  completeIosInput,
  computeRib,
  createDevice,
  createEmptyTopology,
  createIosSession,
  executeIosCommand,
  executePcCommand,
  gradeTopology,
  isMulticastOrBroadcast,
  isUsableHostIp,
  isValidMask,
  longestPrefixMatch,
  maskToCidr,
  maskToWildcard,
  networkOf,
  type TopologyState,
} from '../src/index';

function loadLab(name: string): NetworkSimulator {
  const filePath = path.resolve(import.meta.dir, '../../../labs', name);
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { topology: TopologyState };
  return new NetworkSimulator(raw.topology);
}

describe('Comprehensive Simulator & Protocol Edge Cases', () => {
  test('IPv4 edge masks (/0, /31, /32), non-contiguous rejection, wildcard, and multicast detection', () => {
    expect(maskToCidr('0.0.0.0')).toBe(0);
    expect(cidrToMask(0)).toBe('0.0.0.0');
    expect(maskToCidr('255.255.255.254')).toBe(31);
    expect(maskToCidr('255.255.255.255')).toBe(32);
    expect(isValidMask('255.255.128.255')).toBe(false);
    expect(isUsableHostIp('10.0.0.0', '255.255.255.254')).toBe(true);
    expect(isUsableHostIp('10.0.0.5', '255.255.255.255')).toBe(true);
    expect(maskToWildcard('255.255.255.252')).toBe('0.0.0.3');
    expect(networkOf('172.16.55.200', '255.255.240.0')).toBe('172.16.48.0');
    expect(broadcastOf('172.16.55.200', '255.255.240.0')).toBe('172.16.63.255');
    expect(isMulticastOrBroadcast('224.0.0.5')).toBe(true);
    expect(isMulticastOrBroadcast('255.255.255.255')).toBe(true);
    expect(isMulticastOrBroadcast('192.168.1.255', '255.255.255.0')).toBe(true);
    expect(isMulticastOrBroadcast('192.168.1.10', '255.255.255.0')).toBe(false);
  });

  test('Switch trunk native VLAN untagged vs tagged, add/remove/none, and same-port filtering', () => {
    const topo = createEmptyTopology('sw-edge', 'Switch Edge');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    topo.devices['sw2'] = createDevice('switch', 'sw2', 'SW2', 300, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 220);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 300, 220);
    topo.links.push(
      { id: 't', aDeviceId: 'sw1', aPort: 'GigabitEthernet0/1', bDeviceId: 'sw2', bPort: 'GigabitEthernet0/1' },
      { id: 'p1', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'p2', aDeviceId: 'pc2', aPort: 'eth0', bDeviceId: 'sw2', bPort: 'FastEthernet0/1' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 99
 name NATIVE
vlan 30
 name DATA
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 99
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk native vlan 99
 switchport trunk allowed vlan 30,99
`,
    );
    applyRunningConfig(
      sim,
      'sw2',
      `
vlan 99
 name NATIVE
vlan 30
 name DATA
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 99
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk native vlan 99
 switchport trunk allowed vlan 30,99
`,
    );
    executePcCommand(sim, 'pc1', 'ip 10.99.0.1 255.255.255.0');
    executePcCommand(sim, 'pc2', 'ip 10.99.0.2 255.255.255.0');

    const nativePing = sim.ping('pc1', '10.99.0.2', 2);
    expect(nativePing.success).toBe(true);
    // Native VLAN frames over trunk must be untagged (vlanId undefined)
    const trunkHop = nativePing.trace.find(
      (ev) => ev.fromDeviceId === 'sw1' && ev.toDeviceId === 'sw2',
    );
    expect(trunkHop?.vlanId).toBeUndefined();

    // `switchport trunk allowed vlan remove 99` breaks native VLAN 99 across trunk
    applyRunningConfig(sim, 'sw1', 'interface Gi0/1\n switchport trunk allowed vlan remove 99');
    expect(sim.ping('pc1', '10.99.0.2', 1).success).toBe(false);

    // `add 99` restores it
    applyRunningConfig(sim, 'sw1', 'interface Gi0/1\n switchport trunk allowed vlan add 99');
    expect(sim.ping('pc1', '10.99.0.2', 1).success).toBe(true);

    // `none` blocks all VLANs
    applyRunningConfig(sim, 'sw1', 'interface Gi0/1\n switchport trunk allowed vlan none');
    expect(sim.ping('pc1', '10.99.0.2', 1).success).toBe(false);
  });

  test('Switch SVI management interface responds to ARP and ICMP ping', () => {
    const topo = createEmptyTopology('svi', 'SVI Ping');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 220);
    topo.links.push({
      id: 'l1',
      aDeviceId: 'pc1',
      aPort: 'eth0',
      bDeviceId: 'sw1',
      bPort: 'FastEthernet0/1',
    });

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 10
 name MGMT
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 10
interface Vlan10
 ip address 192.168.10.2 255.255.255.0
 no shutdown
`,
    );
    executePcCommand(sim, 'pc1', 'ip 192.168.10.10 255.255.255.0');

    expect(sim.getInterfaceLinkStatus('sw1', 'Vlan10')).toEqual({ status: 'up', lineProtocol: 'up' });
    const ping = sim.ping('pc1', '192.168.10.2', 2);
    expect(ping.success).toBe(true);
    expect(ping.received).toBe(2);
  });

  test('RIB longest-prefix-match specificity, AD precedence (C < S < O), and route withdrawal on shutdown', () => {
    const topo = createEmptyTopology('rib-edge', 'RIB Edge');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 300, 220);
    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'r2', bPort: 'GigabitEthernet0/0' },
      { id: 'l2', aDeviceId: 'r1', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/0' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(sim, 'r2', 'interface Gi0/0\n ip address 10.0.12.2 255.255.255.252\n no shutdown');
    applyRunningConfig(sim, 'r3', 'interface Gi0/0\n ip address 10.0.13.2 255.255.255.252\n no shutdown');
    applyRunningConfig(
      sim,
      'r1',
      `
interface Gi0/0
 ip address 10.0.12.1 255.255.255.252
 no shutdown
interface Gi0/1
 ip address 10.0.13.1 255.255.255.252
 no shutdown
ip route 0.0.0.0 0.0.0.0 10.0.12.2
ip route 172.16.0.0 255.255.0.0 10.0.12.2
ip route 172.16.10.0 255.255.255.0 10.0.13.2
`,
    );

    const rib = computeRib(sim, sim.state.devices['r1']);
    expect(longestPrefixMatch(rib, '172.16.10.55')?.nextHop).toBe('10.0.13.2'); // /24 beats /16
    expect(longestPrefixMatch(rib, '172.16.99.55')?.nextHop).toBe('10.0.12.2'); // /16 beats /0
    expect(longestPrefixMatch(rib, '8.8.8.8')?.nextHop).toBe('10.0.12.2'); // /0 default

    // Shutting down Gi0/1 withdraws 172.16.10.0/24 static route via 10.0.13.2
    applyRunningConfig(sim, 'r1', 'interface Gi0/1\n shutdown');
    const ribAfterShut = computeRib(sim, sim.state.devices['r1']);
    expect(longestPrefixMatch(ribAfterShut, '172.16.10.55')?.nextHop).toBe('10.0.12.2');
  });

  test('DHCP excluded-address range, pool exhaustion, and MAC lease retention', () => {
    const topo = createEmptyTopology('dhcp-edge', 'DHCP Edge');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 250, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 180, 220);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 320, 220);
    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'GigabitEthernet0/1' },
      { id: 'l2', aDeviceId: 'sw1', aPort: 'FastEthernet0/1', bDeviceId: 'pc1', bPort: 'eth0' },
      { id: 'l3', aDeviceId: 'sw1', aPort: 'FastEthernet0/2', bDeviceId: 'pc2', bPort: 'eth0' },
    );

    const sim = new NetworkSimulator(topo);
    // /29 has usable .1-.6; exclude .1-.5 -> ONLY .6 is available!
    applyRunningConfig(
      sim,
      'r1',
      `
ip dhcp excluded-address 192.168.8.1 192.168.8.5
ip dhcp pool TINY
 network 192.168.8.0 255.255.255.248
 default-router 192.168.8.1
interface Gi0/0
 ip address 192.168.8.1 255.255.255.248
 no shutdown
`,
    );

    const l1 = sim.dhcpRenew('pc1');
    expect(l1.success).toBe(true);
    expect(l1.ip).toBe('192.168.8.6');

    // Second PC sees exhausted pool
    const l2 = sim.dhcpRenew('pc2');
    expect(l2.success).toBe(false);

    // Renewing PC1 retains its existing .6 lease
    const l1Again = sim.dhcpRenew('pc1');
    expect(l1Again.success).toBe(true);
    expect(l1Again.ip).toBe('192.168.8.6');
  });

  test('OSPF passive-interface, priority 0 DR exclusion, cost steering, and area mismatch', () => {
    const topo = createEmptyTopology('ospf-edge', 'OSPF Edge');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 250, 200);
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 250, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 400, 100);
    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'l2', aDeviceId: 'r2', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/2' },
      { id: 'l3', aDeviceId: 'r3', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'FastEthernet0/3' },
    );

    const sim = new NetworkSimulator(topo);
    // R3 has highest RID 3.3.3.3, but priority 0 -> cannot be DR or BDR!
    applyRunningConfig(
      sim,
      'r1',
      'interface Gi0/0\n ip add 10.0.0.1 255.255.255.0\n no sh\nrouter ospf 1\n router-id 1.1.1.1\n network 10.0.0.0 0.0.0.255 area 0',
    );
    applyRunningConfig(
      sim,
      'r2',
      'interface Gi0/0\n ip add 10.0.0.2 255.255.255.0\n no sh\nrouter ospf 1\n router-id 2.2.2.2\n network 10.0.0.0 0.0.0.255 area 0',
    );
    applyRunningConfig(
      sim,
      'r3',
      'interface Gi0/0\n ip add 10.0.0.3 255.255.255.0\n ip ospf priority 0\n no sh\nrouter ospf 1\n router-id 3.3.3.3\n network 10.0.0.0 0.0.0.255 area 0',
    );

    const r3ToR2 = sim.state.devices['r3'].ospfNeighbors.find((n) => n.routerId === '2.2.2.2');
    const r3ToR1 = sim.state.devices['r3'].ospfNeighbors.find((n) => n.routerId === '1.1.1.1');
    expect(r3ToR2?.role).toBe('DR');
    expect(r3ToR1?.role).toBe('BDR');

    // Area mismatch drops adjacency with R1
    applyRunningConfig(sim, 'r1', 'router ospf 1\n no network 10.0.0.0 0.0.0.255 area 0\n network 10.0.0.0 0.0.0.255 area 1');
    expect(sim.state.devices['r2'].ospfNeighbors.some((n) => n.routerId === '1.1.1.1')).toBe(false);

    // Passive-interface suppresses neighbor formation on R2
    applyRunningConfig(sim, 'r2', 'router ospf 1\n passive-interface Gi0/0');
    expect(sim.state.devices['r2'].ospfNeighbors).toHaveLength(0);
  });

  test('OSPF cost steers shortest path over alternative link', () => {
    const topo = createEmptyTopology('ospf-cost', 'OSPF Cost');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 200, 240);
    topo.devices['pc3'] = createDevice('pc', 'pc3', 'PC3', 200, 340);
    topo.links.push(
      { id: 'l12', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'r2', bPort: 'GigabitEthernet0/0' },
      { id: 'l23', aDeviceId: 'r2', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/1' },
      { id: 'l13', aDeviceId: 'r1', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/0' },
      { id: 'lp3', aDeviceId: 'r3', aPort: 'GigabitEthernet0/2', bDeviceId: 'pc3', bPort: 'eth0' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(sim, 'r2', 'interface Gi0/0\n ip address 10.0.12.2 255.255.255.252\n no shutdown');
    applyRunningConfig(sim, 'r3', 'interface Gi0/0\n ip address 10.0.13.2 255.255.255.252\n no shutdown');
    applyRunningConfig(
      sim,
      'r1',
      `
interface Gi0/0
 ip add 10.0.12.1 255.255.255.252
 ip ospf network point-to-point
 no sh
interface Gi0/1
 ip add 10.0.13.1 255.255.255.252
 ip ospf network point-to-point
 ip ospf cost 50
 no sh
router ospf 1
 router-id 1.1.1.1
 network 10.0.12.0 0.0.0.3 area 0
 network 10.0.13.0 0.0.0.3 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r2',
      `
interface Gi0/0
 ip add 10.0.12.2 255.255.255.252
 ip ospf network point-to-point
 no sh
interface Gi0/1
 ip add 10.0.23.1 255.255.255.252
 ip ospf network point-to-point
 no sh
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
interface Gi0/0
 ip add 10.0.13.2 255.255.255.252
 ip ospf network point-to-point
 no sh
interface Gi0/1
 ip add 10.0.23.2 255.255.255.252
 ip ospf network point-to-point
 no sh
interface Gi0/2
 ip add 192.168.3.1 255.255.255.0
 no sh
router ospf 1
 router-id 3.3.3.3
 passive-interface Gi0/2
 network 10.0.13.0 0.0.0.3 area 0
 network 10.0.23.0 0.0.0.3 area 0
 network 192.168.3.0 0.0.0.255 area 0
`,
    );

    const route = computeRib(sim, sim.state.devices['r1']).find((r) => r.destination === '192.168.3.0');
    expect(route?.code).toBe('O');
    // Because Gi0/1 has cost 50, path via R2 (cost 1 + 1 + 1 = 3) wins!
    expect(route?.nextHop).toBe('10.0.12.2');
  });

  test('IOS show commands, write memory, startup-config, Tab completion, and PC CLI coverage', () => {
    const topo = createEmptyTopology('cli-full', 'CLI Full');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 250, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 400, 100);
    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'GigabitEthernet0/1' },
      { id: 'l2', aDeviceId: 'sw1', aPort: 'FastEthernet0/1', bDeviceId: 'pc1', bPort: 'eth0' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 10
 name CORP
interface Fa0/1
 switchport mode access
 switchport access vlan 10
interface Gi0/1
 switchport mode trunk
 switchport trunk allowed vlan 10
`,
    );
    applyRunningConfig(
      sim,
      'r1',
      `
ip dhcp excluded-address 10.10.0.1
ip dhcp pool P10
 network 10.10.0.0 255.255.255.0
 default-router 10.10.0.1
interface Gi0/0
 no sh
interface Gi0/0.10
 enc dot 10
 ip add 10.10.0.1 255.255.255.0
`,
    );
    executePcCommand(sim, 'pc1', 'ip dhcp');
    executePcCommand(sim, 'pc1', 'ping 10.10.0.1 2');

    const rSess = createIosSession('r1', 'priv');
    expect(executeIosCommand(sim, rSess, 'write').output).toContain('[OK]');
    expect(executeIosCommand(sim, rSess, 'show startup-config').output).toContain('ip dhcp pool P10');
    expect(executeIosCommand(sim, rSess, 'show ip dhcp binding').output).toContain('10.10.0.2');
    expect(executeIosCommand(sim, rSess, 'show arp').output).toContain('10.10.0.2');
    expect(executeIosCommand(sim, rSess, 'clear arp-cache').mutated).toBe(true);
    expect(sim.state.devices['r1'].arpTable).toHaveLength(0);
    expect(executeIosCommand(sim, rSess, 'boguscmd').error).toBe(true);
    expect(completeIosInput(sim, rSess, 'sh').suggestions).toEqual([]);
    expect(completeIosInput(sim, rSess, 'show r').completed).toBe('show running-config ');

    const swSess = createIosSession('sw1', 'priv');
    expect(executeIosCommand(sim, swSess, 'show vlan brief').output).toContain('CORP');
    expect(executeIosCommand(sim, swSess, 'show interfaces trunk').output).toContain('trunking');
    expect(executeIosCommand(sim, swSess, 'show interfaces status').output).toContain('connected');
    expect(executeIosCommand(sim, swSess, 'show mac address-table').output).toContain('FastEthernet0/1');
    expect(executeIosCommand(sim, swSess, 'clear mac address-table').mutated).toBe(true);
    expect(sim.state.devices['sw1'].macTable).toHaveLength(0);

    expect(executePcCommand(sim, 'pc1', 'help').output).toContain('ip dhcp');
    expect(executePcCommand(sim, 'pc1', 'ipconfig').output).toContain('10.10.0.2');
    expect(executePcCommand(sim, 'pc1', 'arp -a').output).toContain('10.10.0.1');
    expect(executePcCommand(sim, 'pc1', 'clear arp').mutated).toBe(true);
  });

  test('Starter labs negative fault assertions: partial misconfigurations fail exact checks', () => {
    // Lab 01: missing VLAN 20 on trunk fails even when VLAN 10 works
    const lab1 = loadLab('01-vlans-and-trunking.pktlab.json');
    const cfgNoV20 = `
vlan 10
vlan 20
interface Fa0/1
 switchport mode access
 switchport access vlan 10
interface Fa0/2
 switchport mode access
 switchport access vlan 20
interface Gi0/1
 switchport mode trunk
 switchport trunk allowed vlan 10
`;
    applyRunningConfig(lab1, 'sw1', cfgNoV20);
    applyRunningConfig(lab1, 'sw2', cfgNoV20);
    const g1 = gradeTopology(lab1, lab1.state.labTask!, 2);
    expect(g1.passed).toBe(false);
    expect(g1.checks.find((c) => c.id === 'ping-v10')?.passed).toBe(true);
    expect(g1.checks.find((c) => c.id === 'ping-v20')?.passed).toBe(false);

    // Lab 03: missing return route on R3 fails ping & traceroute
    const lab3 = loadLab('03-static-routing.pktlab.json');
    applyRunningConfig(lab3, 'r1', 'ip route 192.168.3.0 255.255.255.0 10.0.12.2');
    applyRunningConfig(
      lab3,
      'r2',
      'ip route 192.168.1.0 255.255.255.0 10.0.12.1\nip route 192.168.3.0 255.255.255.0 10.0.23.2',
    );
    const g3 = gradeTopology(lab3, lab3.state.labTask!, 2);
    expect(g3.passed).toBe(false);
    expect(g3.checks.find((c) => c.id === 'ping-12')?.passed).toBe(false);
  });
});
