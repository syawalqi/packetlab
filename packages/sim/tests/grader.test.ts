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

describe('Grading Engine Rubric Evaluation', () => {
  test('evaluates vlan_exists, port_mode, route_exists, ospf_neighbor, dhcp_lease, config_contains, and traces', () => {
    const topo = createEmptyTopology('grade-unit', 'Grader Unit');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['r2'] = createDevice('router', 'r2', 'R2', 300, 100);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 220);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 320);

    topo.links.push(
      { id: 'l1', aDeviceId: 'r1', aPort: 'GigabitEthernet0/0', bDeviceId: 'r2', bPort: 'GigabitEthernet0/0' },
      { id: 'l2', aDeviceId: 'r1', aPort: 'GigabitEthernet0/1', bDeviceId: 'sw1', bPort: 'GigabitEthernet0/1' },
      { id: 'l3', aDeviceId: 'sw1', aPort: 'FastEthernet0/1', bDeviceId: 'pc1', bPort: 'eth0' },
    );

    const sim = new NetworkSimulator(topo);
    const task: LabTask = {
      title: 'Full Rubric Test',
      description: 'Check all rubric types',
      objectives: ['Configure VLAN, OSPF, DHCP'],
      hints: [],
      checks: [
        { id: 'c1', description: 'VLAN 10 exists', type: 'vlan_exists', device: 'SW1', vlanId: 10, name: 'USERS' },
        { id: 'c2', description: 'SW1 Fa0/1 access VLAN 10', type: 'port_mode', device: 'SW1', port: 'Fa0/1', mode: 'access', accessVlan: 10 },
        { id: 'c3', description: 'R1-R2 OSPF Full', type: 'ospf_neighbor', device: 'R1', peerRouterId: '2.2.2.2', expectedState: 'Full' },
        { id: 'c4', description: 'R1 learns R2 loopback/LAN via OSPF', type: 'route_exists', device: 'R1', destination: '172.16.2.0', mask: '255.255.255.0', code: 'O' },
        { id: 'c5', description: 'PC1 gets DHCP lease', type: 'dhcp_lease', device: 'PC1', expectedSubnet: '10.10.10.0', expectedMask: '255.255.255.0', expectedGateway: '10.10.10.1' },
        { id: 'c6', description: 'PC1 pings R2 interface', type: 'ping_succeeds', fromDevice: 'PC1', targetIp: '172.16.2.1' },
        { id: 'c7', description: 'R1 hostname matches', type: 'config_contains', device: 'R1', pattern: '^hostname R1$' },
      ],
    };

    // Incomplete fails
    const failGrade = gradeTopology(sim, task, 1);
    expect(failGrade.passed).toBe(false);
    expect(failGrade.isolated).toBe(true);
    expect(failGrade.sourceRevision).toBe(1);
    expect(failGrade.score).toBeLessThan(failGrade.maxScore);

    // Apply solution
    applyRunningConfig(
      sim,
      'sw1',
      `
vlan 10
 name USERS
interface FastEthernet0/1
 switchport mode access
 switchport access vlan 10
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk allowed vlan 10
`,
    );
    applyRunningConfig(
      sim,
      'r1',
      `
ip dhcp excluded-address 10.10.10.1
ip dhcp pool P10
 network 10.10.10.0 255.255.255.0
 default-router 10.10.10.1
interface GigabitEthernet0/0
 ip address 10.0.12.1 255.255.255.252
 ip ospf network point-to-point
 no shutdown
interface GigabitEthernet0/1
 no shutdown
interface GigabitEthernet0/1.10
 encapsulation dot1Q 10
 ip address 10.10.10.1 255.255.255.0
router ospf 1
 router-id 1.1.1.1
 passive-interface GigabitEthernet0/1.10
 network 10.0.12.0 0.0.0.3 area 0
 network 10.10.10.0 0.0.0.255 area 0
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
 ip address 172.16.2.1 255.255.255.0
 no shutdown
router ospf 1
 router-id 2.2.2.2
 network 10.0.12.0 0.0.0.3 area 0
 network 172.16.2.0 0.0.0.255 area 0
`,
    );
    // Note: R2 Gi0/1 has no cable so status is down -> let's attach a dummy PC2 or test OSPF neighbor/route with connected stub or link!
    // Actually let's check: R2 Gi0/1 without a link has status 'down' so it's not advertised as up/up stub network.
    // Let's add PC2 on R2 Gi0/1 so R2 Gi0/1 is up/up!
    sim.state.devices['pc2'] = createDevice('pc', 'pc2', 'PC2', 400, 100);
    sim.state.links.push({
      id: 'l4',
      aDeviceId: 'r2',
      aPort: 'GigabitEthernet0/1',
      bDeviceId: 'pc2',
      bPort: 'eth0',
    });
    sim.convergeRouting();
    executePcCommand(sim, 'pc1', 'ip dhcp');

    const passGrade = gradeTopology(sim, task, 2);
    expect(passGrade.passed).toBe(true);
    expect(passGrade.percentage).toBe(100);
    expect(passGrade.sourceRevision).toBe(2);
  });
});
