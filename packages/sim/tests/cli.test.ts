import { describe, expect, test } from 'bun:test';
import {
  NetworkSimulator,
  applyRunningConfig,
  completeIosInput,
  createDevice,
  createEmptyTopology,
  createIosSession,
  executeIosCommand,
  generateRunningConfig,
  getIosPrompt,
  isReadOnlyIosCommand,
} from '../src/index';

describe('Cisco IOS CLI Parser, Abbreviations, Help, Negation, and Config Round-Trip', () => {
  test('mode transitions, abbreviations, ?, Tab completion, do, and no negation', () => {
    const topo = createEmptyTopology('cli', 'CLI Test');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    const sim = new NetworkSimulator(topo);
    const sess = createIosSession('r1', 'user');

    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1>');
    executeIosCommand(sim, sess, 'en');
    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1#');

    const helpPriv = executeIosCommand(sim, sess, '?');
    expect(helpPriv.output).toContain('configure');
    expect(helpPriv.output).toContain('show');

    const tab = completeIosInput(sim, sess, 'conf');
    expect(tab.completed).toBe('configure ');

    executeIosCommand(sim, sess, 'conf t');
    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1(config)#');

    executeIosCommand(sim, sess, 'int g0/0');
    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1(config-if)#');
    executeIosCommand(sim, sess, 'no sh');
    expect(sim.state.devices['r1'].interfaces['GigabitEthernet0/0'].adminUp).toBe(true);

    executeIosCommand(sim, sess, 'int g0/0.10');
    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1(config-subif)#');
    executeIosCommand(sim, sess, 'enc dot 10');
    executeIosCommand(sim, sess, 'ip add 10.10.10.1 255.255.255.0');

    // `do` exec command inside config-subif mode
    const doShow = executeIosCommand(sim, sess, 'do sh ip int br');
    expect(doShow.output).toContain('GigabitEthernet0/0.10');
    expect(doShow.output).toContain('10.10.10.1');

    // `no` negation removes IP
    executeIosCommand(sim, sess, 'no ip add');
    expect(sim.state.devices['r1'].interfaces['GigabitEthernet0/0'].subinterfaces[10].ipv4).toBeUndefined();

    executeIosCommand(sim, sess, 'end');
    expect(getIosPrompt(sim.state.devices['r1'], sess)).toBe('R1#');
  });

  test('read-only command classifier distinguishes show vs mutating commands', () => {
    expect(isReadOnlyIosCommand('show ip route', 'priv')).toBe(true);
    expect(isReadOnlyIosCommand('do sh running-config', 'config')).toBe(true);
    expect(isReadOnlyIosCommand('conf t', 'priv')).toBe(false);
    expect(isReadOnlyIosCommand('ip route 0.0.0.0 0.0.0.0 10.0.0.1', 'config')).toBe(false);
  });

  test('show running-config round-trip preserves switch and router state', () => {
    const topo = createEmptyTopology('rt', 'Round Trip');
    topo.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    const sim1 = new NetworkSimulator(topo);
    applyRunningConfig(
      sim1,
      'r1',
      `
hostname CoreR1
ip dhcp excluded-address 10.10.10.1
ip dhcp pool LAN10
 network 10.10.10.0 255.255.255.0
 default-router 10.10.10.1
interface GigabitEthernet0/0
 no shutdown
interface GigabitEthernet0/0.10
 encapsulation dot1Q 10
 ip address 10.10.10.1 255.255.255.0
ip route 0.0.0.0 0.0.0.0 10.0.0.2
router ospf 1
 router-id 1.1.1.1
 network 10.10.10.0 0.0.0.255 area 0
`,
    );

    const exported = generateRunningConfig(sim1.state.devices['r1']);
    const topo2 = createEmptyTopology('rt2', 'Round Trip 2');
    topo2.devices['r1'] = createDevice('router', 'r1', 'R1', 100, 100);
    const sim2 = new NetworkSimulator(topo2);
    const applied = applyRunningConfig(sim2, 'r1', exported);
    expect(applied.ok).toBe(true);
    expect(generateRunningConfig(sim2.state.devices['r1'])).toBe(exported);
  });
});
