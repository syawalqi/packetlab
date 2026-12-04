import { describe, expect, test } from 'bun:test';
import {
  NetworkSimulator,
  applyRunningConfig,
  createDevice,
  createEmptyTopology,
  executePcCommand,
} from '../src/index';

describe('L3 Routing: Router-on-a-Stick, Static Routing, and DHCP + Relay', () => {
  test('Router-on-a-Stick inter-VLAN ping, traceroute hops through R1, and local DHCP', () => {
    const topo = createEmptyTopology('roas', 'ROAS Lab');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 200, 50);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 200, 180);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 80, 300);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 320, 300);

    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'sw1', bPort: 'GigabitEthernet0/1' },
      { id: 'l2', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/1' },
      { id: 'l3', aDeviceId: 'pc2', aPort: 'eth0', bDeviceId: 'sw1', bPort: 'FastEthernet0/2' },
    );

    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 10
 name STAFF
vlan 20
 name GUEST
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 10
interface FastEthernet0/2
 switchport mode access
 switchport access vlan 20
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk allowed vlan 10,20
`,
    );

    applyRunningConfig(
      sim,
      'r1',
      `
ip dhcp excluded-address 192.168.10.1
ip dhcp excluded-address 192.168.20.1
ip dhcp pool VLAN10
 network 192.168.10.0 255.255.255.0
 default-router 192.168.10.1
ip dhcp pool VLAN20
 network 192.168.20.0 255.255.255.0
 default-router 192.168.20.1
interface GigabitEthernet0/0
 no shutdown
interface GigabitEthernet0/0.10
 encapsulation dot1Q 10
 ip address 192.168.10.1 255.255.255.0
interface GigabitEthernet0/0.20
 encapsulation dot1Q 20
 ip address 192.168.20.1 255.255.255.0
`,
    );

    const d1 = sim.dhcpRenew('pc1');
    const d2 = sim.dhcpRenew('pc2');
    expect(d1.success).toBe(true);
    expect(d1.ip).toBe('192.168.10.2');
    expect(d1.gateway).toBe('192.168.10.1');
    expect(d2.success).toBe(true);
    expect(d2.ip).toBe('192.168.20.2');
    expect(d2.gateway).toBe('192.168.20.1');

    const ping = sim.ping('pc1', '192.168.20.2', 4);
    expect(ping.success).toBe(true);
    expect(ping.received).toBe(4);

    const trace = sim.traceroute('pc1', '192.168.20.2', 10);
    expect(trace.reached).toBe(true);
    expect(trace.hops).toEqual(['192.168.10.1', '192.168.20.2']);
  });

  test('3-router static routing + traceroute hop verification + DHCP relay (ip helper-address)', () => {
    const topo = createEmptyTopology('static-3r', 'Static 3-Router + DHCP Relay');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 250, 100);
    topo.devices['r3'] = createDevice('router', 'r3', 'R3', 400, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 250);
    topo.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 400, 250);

    topo.links.push(
      { id: 'l1', aDeviceId: 'pc1', aPort: 'eth0', bDeviceId: 'r1', bPort: 'GigabitEthernet0/0' },
      { id: 'l2', aDeviceId: 'r1', aPort: 'GigabitEthernet0/1', bDeviceId: 'r2', bPort: 'GigabitEthernet0/0' },
      { id: 'l3', aDeviceId: 'r2', aPort: 'GigabitEthernet0/1', bDeviceId: 'r3', bPort: 'GigabitEthernet0/0' },
      { id: 'l4', aDeviceId: 'r3', aPort: 'GigabitEthernet0/1', bDeviceId: 'pc2', bPort: 'eth0' },
    );

    const sim = new NetworkSimulator(topo);
    // R1 relays DHCP from PC1 LAN (192.168.1.0/24) to DHCP server on R3 (10.0.23.2)
    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/0
 ip address 192.168.1.1 255.255.255.0
 ip helper-address 10.0.23.2
 no shutdown
interface GigabitEthernet0/1
 ip address 10.0.12.1 255.255.255.252
 no shutdown
ip route 0.0.0.0 0.0.0.0 10.0.12.2
`,
    );

    applyRunningConfig(
      sim,
      'r2',
      `
interface GigabitEthernet0/0
 ip address 10.0.12.2 255.255.255.252
 no shutdown
interface GigabitEthernet0/1
 ip address 10.0.23.1 255.255.255.252
 no shutdown
ip route 192.168.1.0 255.255.255.0 10.0.12.1
ip route 192.168.3.0 255.255.255.0 10.0.23.2
`,
    );

    applyRunningConfig(
      sim,
      'r3',
      `
ip dhcp excluded-address 192.168.1.1
ip dhcp pool LAN_R1
 network 192.168.1.0 255.255.255.0
 default-router 192.168.1.1
 dns-server 8.8.8.8
interface GigabitEthernet0/0
 ip address 10.0.23.2 255.255.255.252
 no shutdown
interface GigabitEthernet0/1
 ip address 192.168.3.1 255.255.255.0
 no shutdown
ip route 0.0.0.0 0.0.0.0 10.0.23.1
`,
    );

    executePcCommand(sim, 'pc2', 'ip 192.168.3.10 255.255.255.0 192.168.3.1');

    // DHCP relay across R1 -> R2 -> R3 -> R2 -> R1 -> PC1
    const lease = sim.dhcpRenew('pc1');
    expect(lease.success).toBe(true);
    expect(lease.ip).toBe('192.168.1.2');
    expect(lease.gateway).toBe('192.168.1.1');

    // Pure probe ping & traceroute
    const probe = sim.runProbe('ping', 'pc1', '192.168.3.10', 5, false);
    expect(probe.success).toBe(true);
    expect(probe.trace.length).toBeGreaterThan(0);

    const tr = sim.runProbe('traceroute', 'pc1', '192.168.3.10', 5, false);
    expect(tr.success).toBe(true);
    expect(tr.hops).toEqual(['192.168.1.1', '10.0.12.2', '10.0.23.2', '192.168.3.10']);
  });
});
