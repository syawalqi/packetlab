import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  NetworkSimulator,
  applyRunningConfig,
  executePcCommand,
  gradeTopology,
  type TopologyState,
} from '../src/index';

function loadStarterLab(name: string): NetworkSimulator {
  const filePath = path.resolve(import.meta.dir, '../../../labs', name);
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    format: string;
    topology: TopologyState;
  };
  expect(raw.format).toBe('packetlab-v1');
  return new NetworkSimulator(raw.topology);
}

describe('Starter CCNA Core Labs Verification', () => {
  test('01-vlans-and-trunking fails initially and passes 100% with reference config', () => {
    const sim = loadStarterLab('01-vlans-and-trunking.pktlab.json');
    const task = sim.state.labTask!;
    expect(gradeTopology(sim, task, 1).passed).toBe(false);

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

    const res = gradeTopology(sim, task, 2);
    expect(res.passed).toBe(true);
    expect(res.percentage).toBe(100);
  });

  test('02-router-on-a-stick fails initially and passes 100% with reference config', () => {
    const sim = loadStarterLab('02-router-on-a-stick.pktlab.json');
    const task = sim.state.labTask!;
    expect(gradeTopology(sim, task, 1).passed).toBe(false);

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
 switchport access vlan 10
interface FastEthernet0/3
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
ip dhcp pool V10
 network 192.168.10.0 255.255.255.0
 default-router 192.168.10.1
ip dhcp pool V20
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
    executePcCommand(sim, 'pc1', 'ip dhcp');
    executePcCommand(sim, 'pc2', 'ip dhcp');
    executePcCommand(sim, 'pc3', 'ip dhcp');

    const res = gradeTopology(sim, task, 2);
    expect(res.passed).toBe(true);
    expect(res.percentage).toBe(100);
  });

  test('03-static-routing fails initially and passes 100% with reference config', () => {
    const sim = loadStarterLab('03-static-routing.pktlab.json');
    const task = sim.state.labTask!;
    expect(gradeTopology(sim, task, 1).passed).toBe(false);

    applyRunningConfig(sim, 'r1', 'ip route 192.168.3.0 255.255.255.0 10.0.12.2');
    applyRunningConfig(
      sim,
      'r2',
      'ip route 192.168.1.0 255.255.255.0 10.0.12.1\nip route 192.168.3.0 255.255.255.0 10.0.23.2',
    );
    applyRunningConfig(sim, 'r3', 'ip route 192.168.1.0 255.255.255.0 10.0.23.1');

    const res = gradeTopology(sim, task, 2);
    expect(res.passed).toBe(true);
    expect(res.percentage).toBe(100);
  });

  test('04-ospf-multi-router fails initially and passes 100% with reference config', () => {
    const sim = loadStarterLab('04-ospf-multi-router.pktlab.json');
    const task = sim.state.labTask!;
    expect(gradeTopology(sim, task, 1).passed).toBe(false);

    applyRunningConfig(
      sim,
      'r1',
      `
interface GigabitEthernet0/2
 ip helper-address 10.0.13.2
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
router ospf 1
 router-id 2.2.2.2
 passive-interface GigabitEthernet0/2
 network 10.0.12.0 0.0.0.3 area 0
 network 10.0.23.0 0.0.0.3 area 0
 network 192.168.2.0 0.0.0.255 area 0
`,
    );
    applyRunningConfig(
      sim,
      'r3',
      `
ip dhcp excluded-address 192.168.1.1
ip dhcp pool LAN1
 network 192.168.1.0 255.255.255.0
 default-router 192.168.1.1
router ospf 1
 router-id 3.3.3.3
 network 10.0.13.0 0.0.0.3 area 0
 network 10.0.23.0 0.0.0.3 area 0
`,
    );
    executePcCommand(sim, 'pc1', 'ip dhcp');

    const res = gradeTopology(sim, task, 2);
    expect(res.passed).toBe(true);
    expect(res.percentage).toBe(100);
  });
});
