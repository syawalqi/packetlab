import { describe, expect, test } from 'bun:test';
import {
  NetworkSimulator,
  applyRunningConfig,
  createDevice,
  createEmptyTopology,
  createIosSession,
  executeIosCommand,
  gradeTopology,
  type LabTask,
} from '../src/index';

describe('Extended IOS CLI, Link Protocol, Negation, and Rubric Coverage', () => {
  test('router ping and traceroute CLI commands succeed over connected link', () => {
    const topo = createEmptyTopology('r-cli', 'Router Ping/Trace');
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
    applyRunningConfig(sim, 'r1', 'interface Gi0/0\n ip add 10.0.0.1 255.255.255.252\n no sh');
    applyRunningConfig(sim, 'r2', 'interface Gi0/0\n ip add 10.0.0.2 255.255.255.252\n no sh');

    const sess = createIosSession('r1', 'priv');
    const p = executeIosCommand(sim, sess, 'ping 10.0.0.2');
    expect(p.output).toContain('Success rate is 100 percent');

    const tr = executeIosCommand(sim, sess, 'traceroute 10.0.0.2');
    expect(tr.output).toContain('10.0.0.2');
  });

  test('no vlan deletes non-default VLAN while protecting VLAN 1', () => {
    const topo = createEmptyTopology('no-vlan', 'No VLAN');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    const sim = new NetworkSimulator(topo);
    const sess = createIosSession('sw1', 'config');
    executeIosCommand(sim, sess, 'vlan 50');
    expect(sim.state.devices['sw1'].vlans[50]).toBeDefined();
    executeIosCommand(sim, sess, 'no vlan 50');
    expect(sim.state.devices['sw1'].vlans[50]).toBeUndefined();
    const errV1 = executeIosCommand(sim, sess, 'no vlan 1');
    expect(errV1.error).toBe(true);
  });

  test('no router ospf clears process, neighbors, LSDB, and OSPF routes', () => {
    const topo = createEmptyTopology('no-ospf', 'No OSPF');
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
      'interface Gi0/0\n ip add 10.0.12.1 255.255.255.252\n ip ospf network point-to-point\n no sh\nrouter ospf 1\n router-id 1.1.1.1\n network 10.0.12.0 0.0.0.3 area 0',
    );
    applyRunningConfig(
      sim,
      'r2',
      'interface Gi0/0\n ip add 10.0.12.2 255.255.255.252\n ip ospf network point-to-point\n no sh\nrouter ospf 1\n router-id 2.2.2.2\n network 10.0.12.0 0.0.0.3 area 0',
    );
    expect(sim.state.devices['r1'].ospfNeighbors).toHaveLength(1);
    applyRunningConfig(sim, 'r1', 'no router ospf 1');
    expect(sim.state.devices['r1'].ospf).toBeUndefined();
    expect(sim.state.devices['r1'].ospfNeighbors).toHaveLength(0);
    expect(sim.state.devices['r2'].ospfNeighbors).toHaveLength(0);
  });

  test('no ip route, no ip helper-address, no ip dhcp pool, and no ip dhcp excluded-address', () => {
    const topo = createEmptyTopology('neg', 'Negation');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    const sim = new NetworkSimulator(topo);
    applyRunningConfig(
      sim,
      'r1',
      `
ip dhcp excluded-address 10.0.0.1
ip dhcp pool TEST
 network 10.0.0.0 255.255.255.0
 default-router 10.0.0.1
interface Gi0/0
 ip helper-address 10.1.1.1
ip route 192.168.50.0 255.255.255.0 10.0.0.2
`,
    );
    expect(sim.state.devices['r1'].dhcpExcluded).toHaveLength(1);
    expect(sim.state.devices['r1'].dhcpPools['TEST']).toBeDefined();
    expect(sim.state.devices['r1'].interfaces['GigabitEthernet0/0'].helperAddresses).toHaveLength(1);
    expect(sim.state.devices['r1'].staticRoutes).toHaveLength(1);

    applyRunningConfig(
      sim,
      'r1',
      `
no ip dhcp excluded-address 10.0.0.1
no ip dhcp pool TEST
interface Gi0/0
 no ip helper-address 10.1.1.1
no ip route 192.168.50.0 255.255.255.0 10.0.0.2
`,
    );
    expect(sim.state.devices['r1'].dhcpExcluded).toHaveLength(0);
    expect(sim.state.devices['r1'].dhcpPools['TEST']).toBeUndefined();
    expect(sim.state.devices['r1'].interfaces['GigabitEthernet0/0'].helperAddresses).toHaveLength(0);
    expect(sim.state.devices['r1'].staticRoutes).toHaveLength(0);
  });

  test('interface description, hostname/no hostname, disable, and do show running-config', () => {
    const topo = createEmptyTopology('misc', 'Misc CLI');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    const sim = new NetworkSimulator(topo);
    const sess = createIosSession('r1', 'priv');
    executeIosCommand(sim, sess, 'conf t');
    executeIosCommand(sim, sess, 'hostname Edge1');
    expect(sim.state.devices['r1'].name).toBe('Edge1');
    executeIosCommand(sim, sess, 'interface Gi0/0');
    executeIosCommand(sim, sess, 'description Uplink to ISP');
    const out = executeIosCommand(sim, sess, 'do show running-config').output;
    expect(out).toContain('hostname Edge1');
    expect(out).toContain('description Uplink to ISP');
    executeIosCommand(sim, sess, 'no hostname');
    expect(sim.state.devices['r1'].name).toBe('Router');
    executeIosCommand(sim, sess, 'end');
    executeIosCommand(sim, sess, 'disable');
    expect(sess.mode).toBe('user');
  });

  test('SVI line protocol is down when no up port carries its VLAN, and up once connected', () => {
    const topo = createEmptyTopology('svi-proto', 'SVI Line Protocol');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 100, 100);
    topo.devices['pc1'] = createDevice('pc', 'pc1', 'PC1', 100, 220);
    topo.links.push({
      id: 'l1',
      aDeviceId: 'sw1',
      aPort: 'FastEthernet0/1',
      bDeviceId: 'pc1',
      bPort: 'eth0',
    });
    const sim = new NetworkSimulator(topo);
    applyRunningConfig(sim, 'sw1', 'vlan 20\ninterface Vlan20\n ip add 10.20.0.1 255.255.255.0\n no sh');
    expect(sim.getInterfaceLinkStatus('sw1', 'Vlan20')).toEqual({ status: 'up', lineProtocol: 'down' });

    applyRunningConfig(sim, 'sw1', 'interface Fa0/1\n switchport mode access\n switchport access vlan 20');
    expect(sim.getInterfaceLinkStatus('sw1', 'Vlan20')).toEqual({ status: 'up', lineProtocol: 'up' });
  });

  test('Router-on-a-Stick subinterface drops to admin-down when parent shuts down or lacks dot1Q', () => {
    const topo = createEmptyTopology('sub-st', 'Subif Status');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 250, 100);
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
      'interface Gi0/0\n no sh\ninterface Gi0/0.10\n ip add 10.10.0.1 255.255.255.0',
    );
    // Missing encapsulation dot1Q -> status up, protocol down
    expect(sim.getInterfaceLinkStatus('r1', 'GigabitEthernet0/0.10')).toEqual({
      status: 'up',
      lineProtocol: 'down',
    });

    applyRunningConfig(sim, 'r1', 'interface Gi0/0.10\n enc dot1Q 10');
    expect(sim.getInterfaceLinkStatus('r1', 'GigabitEthernet0/0.10')).toEqual({
      status: 'up',
      lineProtocol: 'up',
    });

    applyRunningConfig(sim, 'r1', 'interface Gi0/0\n shutdown');
    expect(sim.getInterfaceLinkStatus('r1', 'GigabitEthernet0/0.10')).toEqual({
      status: 'admin-down',
      lineProtocol: 'down',
    });
  });

  test('Rubric checks config_contains negative and ospf_neighbor 2-Way on 4-router broadcast segment', () => {
    const topo = createEmptyTopology('rubric-2way', 'Rubric 2-Way');
    topo.devices['sw1'] = createDevice('switch', 'sw1', 'SW1', 200, 200);
    for (let i = 1; i <= 4; i++) {
      topo.devices[`r${i}`] = createDevice('router', `r${i}`, `R${i}`, i * 100, 100);
      topo.links.push({
        id: `l${i}`,
        aDeviceId: `r${i}`,
        aPort: 'GigabitEthernet0/0',
        bDeviceId: 'sw1',
        bPort: `FastEthernet0/${i}`,
      });
    }
    const sim = new NetworkSimulator(topo);
    for (let i = 1; i <= 4; i++) {
      applyRunningConfig(
        sim,
        `r${i}`,
        `interface Gi0/0\n ip add 10.0.0.${i} 255.255.255.0\n no sh\nrouter ospf 1\n router-id ${i}.${i}.${i}.${i}\n network 10.0.0.0 0.0.0.255 area 0`,
      );
    }
    const task: LabTask = {
      title: 'Broadcast 2-Way Check',
      description: 'Check DROther 2-Way and config pattern',
      objectives: [],
      hints: [],
      checks: [
        { id: 'c1', description: 'R1-R2 DROthers at 2-Way', type: 'ospf_neighbor', device: 'R1', peerRouterId: '2.2.2.2', expectedState: '2-Way' },
        { id: 'c2', description: 'R1 config has router-id 9.9.9.9', type: 'config_contains', device: 'R1', pattern: 'router-id 9\\.9\\.9\\.9' },
      ],
    };
    const res = gradeTopology(sim, task, 1);
    expect(res.passed).toBe(false);
    expect(res.checks.find((c) => c.id === 'c1')?.passed).toBe(true);
    expect(res.checks.find((c) => c.id === 'c2')?.passed).toBe(false);
  });
});
