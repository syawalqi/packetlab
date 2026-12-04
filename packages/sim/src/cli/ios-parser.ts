import {
  isValidIp,
  isValidMask,
  maskToCidr,
  networkOf,
} from '../model/ip';
import type { Device, PacketTraceEvent } from '../model/types';
import { computeRib } from '../engine/router';
import type { NetworkSimulator } from '../engine/simulator';

export type IosMode =
  | 'user'
  | 'priv'
  | 'config'
  | 'config-if'
  | 'config-subif'
  | 'config-vlan'
  | 'config-router'
  | 'dhcp-config';

export interface IosSession {
  deviceId: string;
  mode: IosMode;
  currentInterface?: string;
  currentSubif?: number;
  currentVlan?: number;
  currentOspfPid?: number;
  currentDhcpPool?: string;
}

export interface CliResult {
  output: string;
  mutated: boolean;
  error?: boolean;
  trace?: PacketTraceEvent[];
}

export function createIosSession(deviceId: string, initialMode: IosMode = 'user'): IosSession {
  return { deviceId, mode: initialMode };
}

export function getIosPrompt(device: Device, session: IosSession): string {
  const host = device.name;
  switch (session.mode) {
    case 'user':
      return `${host}>`;
    case 'priv':
      return `${host}#`;
    case 'config':
      return `${host}(config)#`;
    case 'config-if':
      return `${host}(config-if)#`;
    case 'config-subif':
      return `${host}(config-subif)#`;
    case 'config-vlan':
      return `${host}(config-vlan)#`;
    case 'config-router':
      return `${host}(config-router)#`;
    case 'dhcp-config':
      return `${host}(dhcp-config)#`;
  }
}

export function canonicalizeInterfaceName(
  device: Device,
  rawTokens: string[],
): string | null {
  const joined = rawTokens.join('').trim().toLowerCase();
  if (!joined) return null;

  // Handle Vlan SVI
  const vlanMatch = /^(?:vl|vla|vlan)(\d+)$/.exec(joined);
  if (vlanMatch) {
    return `Vlan${Number(vlanMatch[1])}`;
  }

  // Handle physical & subinterfaces: gi0/0, g0/0, gigabitethernet0/0, fa0/1, f0/1, eth0
  const m = /^([a-z-]+)(\d+(?:\/\d+)*)(?:\.(\d+))?$/.exec(joined);
  if (!m) return null;
  const [, prefix, num, sub] = m;

  let matchedPhys: string | null = null;
  const candidates = Object.keys(device.interfaces);
  for (const cand of candidates) {
    const cm = /^([a-z-]+)(\d+(?:\/\d+)*)$/i.exec(cand);
    if (!cm) continue;
    const [, cPrefix, cNum] = cm;
    if (cNum === num && cPrefix.toLowerCase().startsWith(prefix)) {
      if (matchedPhys !== null) return null; // ambiguous
      matchedPhys = cand;
    }
  }
  if (!matchedPhys) return null;
  return sub !== undefined ? `${matchedPhys}.${Number(sub)}` : matchedPhys;
}

export function matchKeyword(input: string, options: string[]): string | null {
  const lower = input.toLowerCase();
  const exact = options.find((o) => o.toLowerCase() === lower);
  if (exact) return exact;
  const matches = options.filter((o) => o.toLowerCase().startsWith(lower));
  return matches.length === 1 ? matches[0] : null;
}

function parseVlanList(spec: string): number[] | null {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [aStr, bStr] = trimmed.split('-');
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > 4094 || a > b) {
        return null;
      }
      for (let v = a; v <= b; v++) out.add(v);
    } else {
      const v = Number(trimmed);
      if (!Number.isInteger(v) || v < 1 || v > 4094) return null;
      out.add(v);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

const HELP_BY_MODE: Record<IosMode, Array<[string, string]>> = {
  user: [
    ['enable', 'Turn on privileged commands'],
    ['show', 'Show running system information'],
    ['ping', 'Send echo messages'],
    ['traceroute', 'Trace route to destination'],
    ['exit', 'Exit from the EXEC'],
  ],
  priv: [
    ['configure', 'Enter configuration mode'],
    ['show', 'Show running system information'],
    ['ping', 'Send echo messages'],
    ['traceroute', 'Trace route to destination'],
    ['clear', 'Reset functions'],
    ['write', 'Write running configuration to memory'],
    ['copy', 'Copy from one file to another'],
    ['disable', 'Turn off privileged commands'],
    ['exit', 'Exit from the EXEC'],
  ],
  config: [
    ['hostname', 'Set system network name'],
    ['interface', 'Select an interface to configure'],
    ['vlan', 'Vlan commands'],
    ['ip', 'Global IP configuration subcommands'],
    ['router', 'Enable a routing process'],
    ['no', 'Negate a command or set its defaults'],
    ['do', 'To run exec commands in config mode'],
    ['exit', 'Exit from configure mode'],
    ['end', 'Exit from configure mode'],
  ],
  'config-if': [
    ['ip', 'Interface Internet Protocol config commands'],
    ['switchport', 'Set switching mode characteristics'],
    ['shutdown', 'Shutdown the selected interface'],
    ['description', 'Interface specific description'],
    ['no', 'Negate a command or set its defaults'],
    ['do', 'To run exec commands in config mode'],
    ['exit', 'Exit from interface configuration mode'],
    ['end', 'Exit from configure mode'],
  ],
  'config-subif': [
    ['encapsulation', 'Set encapsulation type for an interface'],
    ['ip', 'Interface Internet Protocol config commands'],
    ['shutdown', 'Shutdown the selected interface'],
    ['description', 'Interface specific description'],
    ['no', 'Negate a command or set its defaults'],
    ['do', 'To run exec commands in config mode'],
    ['exit', 'Exit from interface configuration mode'],
    ['end', 'Exit from configure mode'],
  ],
  'config-vlan': [
    ['name', 'Ascii name of the VLAN'],
    ['no', 'Negate a command or set its defaults'],
    ['exit', 'Exit from VLAN configuration mode'],
    ['end', 'Exit from configure mode'],
  ],
  'config-router': [
    ['router-id', 'Router-id for this OSPF process'],
    ['network', 'Enable routing on an IP network'],
    ['passive-interface', 'Suppress routing updates on an interface'],
    ['no', 'Negate a command or set its defaults'],
    ['do', 'To run exec commands in config mode'],
    ['exit', 'Exit from routing protocol configuration mode'],
    ['end', 'Exit from configure mode'],
  ],
  'dhcp-config': [
    ['network', 'Network number and mask'],
    ['default-router', 'Default routers'],
    ['dns-server', 'DNS servers'],
    ['no', 'Negate a command or set its defaults'],
    ['exit', 'Exit from DHCP pool configuration mode'],
    ['end', 'Exit from configure mode'],
  ],
};

function formatHelp(entries: Array<[string, string]>): string {
  return entries
    .map(([cmd, desc]) => `  ${cmd.padEnd(20)} ${desc}`)
    .join('\n');
}

export function completeIosInput(
  sim: NetworkSimulator,
  session: IosSession,
  input: string,
): { completed: string; suggestions: string[] } {
  const trimmedLeft = input.trimStart();
  const hasTrailingSpace = /\s$/.test(input);
  const parts = trimmedLeft.length === 0 ? [] : trimmedLeft.split(/\s+/);
  const commands = HELP_BY_MODE[session.mode].map(([c]) => c);

  if (parts.length === 0) {
    return { completed: input, suggestions: commands };
  }

  if (parts.length === 1 && !hasTrailingSpace) {
    const matches = commands.filter((c) => c.startsWith(parts[0].toLowerCase()));
    if (matches.length === 1) {
      return { completed: `${matches[0]} `, suggestions: [] };
    }
    return { completed: input, suggestions: matches };
  }

  const dev = sim.state.devices[session.deviceId];
  if (!dev) return { completed: input, suggestions: [] };

  // Second token completions for common commands
  const first = matchKeyword(parts[0], commands);
  if (first === 'show' && ((parts.length === 2 && !hasTrailingSpace) || (parts.length === 1 && hasTrailingSpace))) {
    const showOpts = [
      'running-config',
      'startup-config',
      'ip',
      'interfaces',
      'vlan',
      'mac',
      'arp',
    ];
    const prefix = hasTrailingSpace ? '' : parts[1].toLowerCase();
    const matches = showOpts.filter((o) => o.startsWith(prefix));
    if (matches.length === 1 && !hasTrailingSpace) {
      return { completed: `show ${matches[0]} `, suggestions: [] };
    }
    return { completed: input, suggestions: matches };
  }

  if (first === 'interface' && ((parts.length === 2 && !hasTrailingSpace) || (parts.length === 1 && hasTrailingSpace))) {
    const ifNames = Object.keys(dev.interfaces);
    const prefix = hasTrailingSpace ? '' : parts[1].toLowerCase();
    const matches = ifNames.filter((i) => i.toLowerCase().startsWith(prefix));
    if (matches.length === 1 && !hasTrailingSpace) {
      return { completed: `interface ${matches[0]} `, suggestions: [] };
    }
    return { completed: input, suggestions: matches };
  }

  return { completed: input, suggestions: [] };
}

export function isReadOnlyIosCommand(line: string, mode: IosMode): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed === '?' || trimmed.endsWith('?')) return true;
  const tokens = trimmed.split(/\s+/);
  const first = tokens[0].toLowerCase();

  if (first === 'enable' || first === 'disable' || first === 'exit' || first === 'end') {
    return true;
  }
  if ((mode === 'user' || mode === 'priv') && matchKeyword(first, ['show'])) {
    return true;
  }
  if (first === 'do' && tokens.length >= 2) {
    return Boolean(matchKeyword(tokens[1], ['show']));
  }
  return false;
}

export function generateRunningConfig(device: Device): string {
  const lines: string[] = [];
  lines.push('!');
  lines.push(`hostname ${device.name}`);
  lines.push('!');

  // DHCP excluded addresses
  for (const ex of device.dhcpExcluded) {
    if (ex.low === ex.high) {
      lines.push(`ip dhcp excluded-address ${ex.low}`);
    } else {
      lines.push(`ip dhcp excluded-address ${ex.low} ${ex.high}`);
    }
  }

  // DHCP pools
  for (const pool of Object.values(device.dhcpPools)) {
    lines.push(`ip dhcp pool ${pool.name}`);
    if (pool.network && pool.mask) {
      lines.push(` network ${pool.network} ${pool.mask}`);
    }
    if (pool.defaultRouter) {
      lines.push(` default-router ${pool.defaultRouter}`);
    }
    if (pool.dnsServer) {
      lines.push(` dns-server ${pool.dnsServer}`);
    }
    lines.push('!');
  }

  // VLANs (exclude VLAN 1 default unless renamed)
  const vlanIds = Object.keys(device.vlans)
    .map(Number)
    .sort((a, b) => a - b);
  for (const vid of vlanIds) {
    if (vid === 1 && device.vlans[vid].name === 'default') continue;
    lines.push(`vlan ${vid}`);
    if (device.vlans[vid].name !== `VLAN${String(vid).padStart(4, '0')}`) {
      lines.push(` name ${device.vlans[vid].name}`);
    }
    lines.push('!');
  }

  // Physical interfaces & subinterfaces
  for (const iface of Object.values(device.interfaces)) {
    lines.push(`interface ${iface.name}`);
    if (iface.description) {
      lines.push(` description ${iface.description}`);
    }
    if (iface.switchport) {
      const sp = iface.switchport;
      if (sp.mode === 'trunk') {
        lines.push(' switchport mode trunk');
        if (sp.nativeVlan !== 1) {
          lines.push(` switchport trunk native vlan ${sp.nativeVlan}`);
        }
        if (sp.trunkAllowedVlans !== 'all') {
          lines.push(` switchport trunk allowed vlan ${sp.trunkAllowedVlans.join(',')}`);
        }
      } else if (sp.accessVlan !== 1) {
        lines.push(' switchport mode access');
        lines.push(` switchport access vlan ${sp.accessVlan}`);
      }
    }
    if (iface.ipv4) {
      lines.push(` ip address ${iface.ipv4.address} ${iface.ipv4.mask}`);
    }
    for (const h of iface.helperAddresses) {
      lines.push(` ip helper-address ${h}`);
    }
    if (iface.ospf.networkType === 'point-to-point') {
      lines.push(' ip ospf network point-to-point');
    }
    if (iface.ospf.priority !== 1) {
      lines.push(` ip ospf priority ${iface.ospf.priority}`);
    }
    if (iface.ospf.cost !== 1) {
      lines.push(` ip ospf cost ${iface.ospf.cost}`);
    }
    if (device.kind === 'router') {
      if (iface.adminUp) {
        lines.push(' no shutdown');
      } else {
        lines.push(' shutdown');
      }
    } else if (!iface.adminUp) {
      lines.push(' shutdown');
    }
    lines.push('!');

    const subIds = Object.keys(iface.subinterfaces)
      .map(Number)
      .sort((a, b) => a - b);
    for (const sid of subIds) {
      const sub = iface.subinterfaces[sid];
      lines.push(`interface ${sub.name}`);
      if (sub.description) {
        lines.push(` description ${sub.description}`);
      }
      if (sub.dot1qVlan !== undefined) {
        lines.push(` encapsulation dot1Q ${sub.dot1qVlan}`);
      }
      if (sub.ipv4) {
        lines.push(` ip address ${sub.ipv4.address} ${sub.ipv4.mask}`);
      }
      for (const h of sub.helperAddresses) {
        lines.push(` ip helper-address ${h}`);
      }
      if (!sub.adminUp) {
        lines.push(' shutdown');
      }
      lines.push('!');
    }
  }

  // SVIs
  for (const svi of Object.values(device.svis)) {
    if (!svi.ipv4 && !svi.adminUp && svi.vlanId === 1) continue;
    lines.push(`interface Vlan${svi.vlanId}`);
    if (svi.ipv4) {
      lines.push(` ip address ${svi.ipv4.address} ${svi.ipv4.mask}`);
    }
    if (svi.adminUp) {
      lines.push(' no shutdown');
    } else {
      lines.push(' shutdown');
    }
    lines.push('!');
  }

  if (device.defaultGateway) {
    lines.push(`ip default-gateway ${device.defaultGateway}`);
  }

  // OSPF
  if (device.ospf) {
    lines.push(`router ospf ${device.ospf.processId}`);
    if (device.ospf.routerId) {
      lines.push(` router-id ${device.ospf.routerId}`);
    }
    for (const p of device.ospf.passiveInterfaces) {
      lines.push(` passive-interface ${p}`);
    }
    for (const net of device.ospf.networks) {
      lines.push(` network ${net.network} ${net.wildcard} area ${net.area}`);
    }
    lines.push('!');
  }

  // Static routes
  for (const sr of device.staticRoutes) {
    const target = sr.nextHop ?? sr.exitInterface ?? '';
    lines.push(`ip route ${sr.destination} ${sr.mask} ${target}`);
  }

  lines.push('end');
  return lines.join('\n');
}

export function applyRunningConfig(
  sim: NetworkSimulator,
  deviceId: string,
  configText: string,
): { ok: boolean; errors: string[] } {
  const session = createIosSession(deviceId, 'config');
  const errors: string[] = [];
  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === 'end') continue;
    if (line === '!') {
      session.mode = 'config';
      session.currentInterface = undefined;
      session.currentSubif = undefined;
      session.currentVlan = undefined;
      session.currentOspfPid = undefined;
      session.currentDhcpPool = undefined;
      continue;
    }
    const res = executeIosCommand(sim, session, line);
    if (res.error) {
      errors.push(`${line}: ${res.output}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function isGlobalFallbackCommand(tokens: string[]): boolean {
  const isNo = tokens[0]?.toLowerCase() === 'no';
  const args = isNo ? tokens.slice(1) : tokens;
  if (args.length === 0) return false;
  const kw = matchKeyword(args[0], ['hostname', 'interface', 'vlan', 'ip', 'router']);
  if (!kw) return false;
  if (kw === 'ip') {
    const sub = matchKeyword(args[1] ?? '', ['route', 'dhcp', 'default-gateway', 'routing']);
    return sub !== null;
  }
  return true;
}

export function executeIosCommand(
  sim: NetworkSimulator,
  session: IosSession,
  rawInput: string,
): CliResult {
  const dev = sim.state.devices[session.deviceId];
  if (!dev) return { output: '% Device not found', mutated: false, error: true };

  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.startsWith('!')) {
    return { output: '', mutated: false };
  }

  if (trimmed === '?') {
    return { output: formatHelp(HELP_BY_MODE[session.mode]), mutated: false };
  }

  const tokens = trimmed.split(/\s+/);
  const firstLower = tokens[0].toLowerCase();

  // Handle `do <exec-cmd>` in any config mode
  if (session.mode !== 'user' && session.mode !== 'priv' && firstLower === 'do') {
    if (tokens.length < 2) {
      return { output: '% Incomplete command.', mutated: false, error: true };
    }
    const subSession: IosSession = { deviceId: session.deviceId, mode: 'priv' };
    return executeIosCommand(sim, subSession, tokens.slice(1).join(' '));
  }

  // Common exit / end
  if (firstLower === 'end' && session.mode !== 'user' && session.mode !== 'priv') {
    session.mode = 'priv';
    session.currentInterface = undefined;
    session.currentSubif = undefined;
    session.currentVlan = undefined;
    session.currentOspfPid = undefined;
    session.currentDhcpPool = undefined;
    return { output: '', mutated: false };
  }

  if (firstLower === 'exit') {
    switch (session.mode) {
      case 'user':
        return { output: '', mutated: false };
      case 'priv':
        session.mode = 'user';
        return { output: '', mutated: false };
      case 'config':
        session.mode = 'priv';
        return { output: '', mutated: false };
      default:
        session.mode = 'config';
        session.currentInterface = undefined;
        session.currentSubif = undefined;
        session.currentVlan = undefined;
        session.currentOspfPid = undefined;
        session.currentDhcpPool = undefined;
        return { output: '', mutated: false };
    }
  }

  // User EXEC mode
  if (session.mode === 'user') {
    const kw = matchKeyword(firstLower, ['enable', 'show', 'ping', 'traceroute']);
    if (!kw) {
      return { output: '% Invalid input detected.', mutated: false, error: true };
    }
    if (kw === 'enable') {
      session.mode = 'priv';
      return { output: '', mutated: false };
    }
    if (kw === 'show') {
      return handleShowCommand(sim, dev, tokens.slice(1));
    }
    if (kw === 'ping') {
      return handleExecPing(sim, dev, tokens.slice(1));
    }
    if (kw === 'traceroute') {
      return handleExecTraceroute(sim, dev, tokens.slice(1));
    }
  }

  // Privileged EXEC mode
  if (session.mode === 'priv') {
    const kw = matchKeyword(firstLower, [
      'configure',
      'show',
      'ping',
      'traceroute',
      'clear',
      'write',
      'copy',
      'disable',
    ]);
    if (!kw) {
      return { output: '% Invalid input detected.', mutated: false, error: true };
    }
    if (kw === 'disable') {
      session.mode = 'user';
      return { output: '', mutated: false };
    }
    if (kw === 'configure') {
      if (tokens.length < 2 || !matchKeyword(tokens[1], ['terminal'])) {
        return { output: '% Specify "configure terminal".', mutated: false, error: true };
      }
      session.mode = 'config';
      return {
        output: 'Enter configuration commands, one per line.  End with CNTL/Z.',
        mutated: false,
      };
    }
    if (kw === 'show') {
      return handleShowCommand(sim, dev, tokens.slice(1));
    }
    if (kw === 'ping') {
      return handleExecPing(sim, dev, tokens.slice(1));
    }
    if (kw === 'traceroute') {
      return handleExecTraceroute(sim, dev, tokens.slice(1));
    }
    if (kw === 'write') {
      dev.startupConfig = generateRunningConfig(dev);
      return { output: 'Building configuration...\n[OK]', mutated: true };
    }
    if (kw === 'copy') {
      if (tokens.length >= 3 && tokens[1].toLowerCase().startsWith('run') && tokens[2].toLowerCase().startsWith('start')) {
        dev.startupConfig = generateRunningConfig(dev);
        return { output: 'Building configuration...\n[OK]', mutated: true };
      }
      return { output: '% Invalid copy command.', mutated: false, error: true };
    }
    if (kw === 'clear') {
      const sub = tokens[1]?.toLowerCase() ?? '';
      if (sub.startsWith('arp')) {
        dev.arpTable = [];
        return { output: '', mutated: true };
      }
      if (sub.startsWith('mac')) {
        dev.macTable = dev.macTable.filter((m) => m.type === 'static');
        return { output: '', mutated: true };
      }
      return { output: '% Invalid clear command.', mutated: false, error: true };
    }
  }

  // Global Config mode
  if (session.mode === 'config') {
    return handleGlobalConfig(sim, dev, session, tokens);
  }

  // Allow Cisco IOS direct jumping from config submodes back to global config commands
  if (isGlobalFallbackCommand(tokens)) {
    session.mode = 'config';
    session.currentInterface = undefined;
    session.currentSubif = undefined;
    session.currentVlan = undefined;
    session.currentOspfPid = undefined;
    session.currentDhcpPool = undefined;
    return handleGlobalConfig(sim, dev, session, tokens);
  }

  // Interface / Subinterface Config mode
  if (session.mode === 'config-if' || session.mode === 'config-subif') {
    return handleInterfaceConfig(sim, dev, session, tokens);
  }

  // VLAN Config mode
  if (session.mode === 'config-vlan') {
    const vid = session.currentVlan;
    if (vid === undefined || !dev.vlans[vid]) {
      session.mode = 'config';
      return { output: '% VLAN no longer exists.', mutated: false, error: true };
    }
    const kw = matchKeyword(firstLower, ['name', 'no']);
    if (kw === 'name' && tokens[1]) {
      dev.vlans[vid].name = tokens[1];
      return { output: '', mutated: true };
    }
    if (kw === 'no' && tokens[1]?.toLowerCase() === 'name') {
      dev.vlans[vid].name = `VLAN${String(vid).padStart(4, '0')}`;
      return { output: '', mutated: true };
    }
    return { output: '% Invalid input detected.', mutated: false, error: true };
  }

  // Router OSPF Config mode
  if (session.mode === 'config-router') {
    return handleRouterOspfConfig(sim, dev, tokens);
  }

  // DHCP Pool Config mode
  if (session.mode === 'dhcp-config') {
    return handleDhcpPoolConfig(dev, session, tokens);
  }

  return { output: '% Invalid input detected.', mutated: false, error: true };
}

function handleExecPing(sim: NetworkSimulator, dev: Device, args: string[]): CliResult {
  const target = args[0];
  if (!target || !isValidIp(target)) {
    return { output: '% Usage: ping <ip-address>', mutated: false, error: true };
  }
  const res = sim.ping(dev.id, target, 4);
  return {
    output: res.lines.join('\n'),
    mutated: true,
    trace: res.trace,
  };
}

function handleExecTraceroute(sim: NetworkSimulator, dev: Device, args: string[]): CliResult {
  const target = args[0];
  if (!target || !isValidIp(target)) {
    return { output: '% Usage: traceroute <ip-address>', mutated: false, error: true };
  }
  const res = sim.traceroute(dev.id, target, 16);
  return {
    output: res.lines.join('\n'),
    mutated: true,
    trace: res.trace,
  };
}

function handleGlobalConfig(
  sim: NetworkSimulator,
  dev: Device,
  session: IosSession,
  tokens: string[],
): CliResult {
  const isNo = tokens[0].toLowerCase() === 'no';
  const args = isNo ? tokens.slice(1) : tokens;
  if (args.length === 0) {
    return { output: '% Incomplete command.', mutated: false, error: true };
  }

  const kw = matchKeyword(args[0], ['hostname', 'interface', 'vlan', 'ip', 'router']);
  if (!kw) {
    return { output: '% Invalid input detected.', mutated: false, error: true };
  }

  if (kw === 'hostname') {
    if (isNo) {
      dev.name = dev.kind === 'router' ? 'Router' : 'Switch';
      return { output: '', mutated: true };
    }
    if (!args[1]) return { output: '% Incomplete command.', mutated: false, error: true };
    dev.name = args[1];
    return { output: '', mutated: true };
  }

  if (kw === 'interface') {
    if (args.length < 2) return { output: '% Incomplete command.', mutated: false, error: true };
    const ifName = canonicalizeInterfaceName(dev, args.slice(1));
    if (!ifName) {
      return { output: '% Invalid interface type and number.', mutated: false, error: true };
    }

    // SVI interface Vlan<N>
    const sviMatch = /^Vlan(\d+)$/.exec(ifName);
    if (sviMatch) {
      if (dev.kind !== 'switch') {
        return { output: '% SVI interfaces are only supported on switches.', mutated: false, error: true };
      }
      const vid = Number(sviMatch[1]);
      if (isNo) {
        if (vid !== 1) delete dev.svis[vid];
        return { output: '', mutated: true };
      }
      if (!dev.svis[vid]) {
        dev.svis[vid] = {
          vlanId: vid,
          name: `Vlan${vid}`,
          adminUp: false,
          mac: dev.interfaces[Object.keys(dev.interfaces)[0]]?.mac ?? '02:00:00:00:00:01',
        };
      }
      session.mode = 'config-if';
      session.currentInterface = ifName;
      session.currentSubif = undefined;
      return { output: '', mutated: true };
    }

    // Subinterface
    const dotIdx = ifName.indexOf('.');
    if (dotIdx > 0) {
      if (dev.kind !== 'router') {
        return { output: '% Subinterfaces are only supported on routers.', mutated: false, error: true };
      }
      const parentName = ifName.slice(0, dotIdx);
      const subId = Number(ifName.slice(dotIdx + 1));
      const parent = dev.interfaces[parentName];
      if (!parent || !Number.isInteger(subId) || subId < 1) {
        return { output: '% Invalid subinterface.', mutated: false, error: true };
      }
      if (isNo) {
        delete parent.subinterfaces[subId];
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      if (!parent.subinterfaces[subId]) {
        parent.subinterfaces[subId] = {
          id: subId,
          name: ifName,
          adminUp: true,
          helperAddresses: [],
        };
      }
      session.mode = 'config-subif';
      session.currentInterface = parentName;
      session.currentSubif = subId;
      return { output: '', mutated: true };
    }

    if (!dev.interfaces[ifName]) {
      return { output: '% Interface does not exist.', mutated: false, error: true };
    }
    session.mode = 'config-if';
    session.currentInterface = ifName;
    session.currentSubif = undefined;
    return { output: '', mutated: false };
  }

  if (kw === 'vlan') {
    if (dev.kind !== 'switch') {
      return { output: '% VLAN database is only supported on switches.', mutated: false, error: true };
    }
    const vid = Number(args[1]);
    if (!Number.isInteger(vid) || vid < 1 || vid > 4094) {
      return { output: '% Invalid VLAN ID (1-4094).', mutated: false, error: true };
    }
    if (isNo) {
      if (vid === 1) return { output: '% Default VLAN 1 cannot be deleted.', mutated: false, error: true };
      delete dev.vlans[vid];
      return { output: '', mutated: true };
    }
    if (!dev.vlans[vid]) {
      dev.vlans[vid] = { id: vid, name: `VLAN${String(vid).padStart(4, '0')}` };
    }
    session.mode = 'config-vlan';
    session.currentVlan = vid;
    return { output: '', mutated: true };
  }

  if (kw === 'router') {
    if (dev.kind !== 'router') {
      return { output: '% Dynamic routing is only supported on routers.', mutated: false, error: true };
    }
    const proto = matchKeyword(args[1] ?? '', ['ospf']);
    if (proto !== 'ospf') {
      return { output: '% Only "router ospf <process-id>" is supported.', mutated: false, error: true };
    }
    const pid = Number(args[2]);
    if (!Number.isInteger(pid) || pid < 1 || pid > 65535) {
      return { output: '% Invalid OSPF process ID.', mutated: false, error: true };
    }
    if (isNo) {
      dev.ospf = undefined;
      dev.ospfNeighbors = [];
      dev.ospfLsdb = {};
      dev.ospfRoutes = [];
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (!dev.ospf || dev.ospf.processId !== pid) {
      dev.ospf = {
        processId: pid,
        networks: [],
        passiveInterfaces: [],
      };
    }
    session.mode = 'config-router';
    session.currentOspfPid = pid;
    return { output: '', mutated: true };
  }

  if (kw === 'ip') {
    const sub = matchKeyword(args[1] ?? '', ['route', 'dhcp', 'default-gateway', 'routing']);
    if (!sub) return { output: '% Invalid ip command.', mutated: false, error: true };

    if (sub === 'routing') {
      return { output: '', mutated: false };
    }

    if (sub === 'default-gateway') {
      if (isNo) {
        dev.defaultGateway = undefined;
        return { output: '', mutated: true };
      }
      if (!args[2] || !isValidIp(args[2])) {
        return { output: '% Invalid gateway IP address.', mutated: false, error: true };
      }
      dev.defaultGateway = args[2];
      return { output: '', mutated: true };
    }

    if (sub === 'route') {
      if (dev.kind !== 'router') {
        return { output: '% ip route is only supported on routers.', mutated: false, error: true };
      }
      if (args.length < 5) {
        return { output: '% Usage: ip route <dest> <mask> <next-hop | exit-interface>', mutated: false, error: true };
      }
      const [, , dest, mask, targetRaw] = args;
      if (!isValidIp(dest) || !isValidMask(mask)) {
        return { output: '% Invalid network or subnet mask.', mutated: false, error: true };
      }
      const net = networkOf(dest, mask);
      const isNextHopIp = isValidIp(targetRaw);
      const exitIf = isNextHopIp ? undefined : canonicalizeInterfaceName(dev, [targetRaw]);
      if (!isNextHopIp && !exitIf) {
        return { output: '% Invalid next-hop IP or exit interface.', mutated: false, error: true };
      }

      if (isNo) {
        dev.staticRoutes = dev.staticRoutes.filter(
          (r) =>
            !(
              r.destination === net &&
              r.mask === mask &&
              (isNextHopIp ? r.nextHop === targetRaw : r.exitInterface === exitIf)
            ),
        );
        return { output: '', mutated: true };
      }

      const exists = dev.staticRoutes.some(
        (r) =>
          r.destination === net &&
          r.mask === mask &&
          r.nextHop === (isNextHopIp ? targetRaw : undefined) &&
          r.exitInterface === exitIf,
      );
      if (!exists) {
        dev.staticRoutes.push({
          destination: net,
          mask,
          nextHop: isNextHopIp ? targetRaw : undefined,
          exitInterface: exitIf ?? undefined,
          adminDistance: 1,
        });
      }
      return { output: '', mutated: true };
    }

    if (sub === 'dhcp') {
      const dSub = matchKeyword(args[2] ?? '', ['excluded-address', 'pool']);
      if (dSub === 'excluded-address') {
        const low = args[3];
        const high = args[4] ?? low;
        if (!low || !isValidIp(low) || !isValidIp(high)) {
          return { output: '% Invalid excluded IP address.', mutated: false, error: true };
        }
        if (isNo) {
          dev.dhcpExcluded = dev.dhcpExcluded.filter((e) => !(e.low === low && e.high === high));
          return { output: '', mutated: true };
        }
        dev.dhcpExcluded.push({ low, high });
        return { output: '', mutated: true };
      }
      if (dSub === 'pool') {
        const name = args[3];
        if (!name) return { output: '% Specify pool name.', mutated: false, error: true };
        if (isNo) {
          delete dev.dhcpPools[name];
          return { output: '', mutated: true };
        }
        if (!dev.dhcpPools[name]) {
          dev.dhcpPools[name] = { name };
        }
        session.mode = 'dhcp-config';
        session.currentDhcpPool = name;
        return { output: '', mutated: true };
      }
    }
  }

  return { output: '% Invalid input detected.', mutated: false, error: true };
}

function handleInterfaceConfig(
  sim: NetworkSimulator,
  dev: Device,
  session: IosSession,
  tokens: string[],
): CliResult {
  const isNo = tokens[0].toLowerCase() === 'no';
  const args = isNo ? tokens.slice(1) : tokens;
  if (args.length === 0) return { output: '% Incomplete command.', mutated: false, error: true };

  const curIfName = session.currentInterface;
  if (!curIfName) return { output: '% No active interface.', mutated: false, error: true };

  const kw = matchKeyword(args[0], [
    'shutdown',
    'description',
    'ip',
    'switchport',
    'encapsulation',
  ]);
  if (!kw) return { output: '% Invalid input detected.', mutated: false, error: true };

  // SVI branch
  const sviMatch = /^Vlan(\d+)$/.exec(curIfName);
  if (sviMatch) {
    const svi = dev.svis[Number(sviMatch[1])];
    if (!svi) return { output: '% SVI not found.', mutated: false, error: true };
    if (kw === 'shutdown') {
      svi.adminUp = isNo;
      return { output: '', mutated: true };
    }
    if (kw === 'ip' && matchKeyword(args[1] ?? '', ['address']) === 'address') {
      if (isNo) {
        svi.ipv4 = undefined;
        return { output: '', mutated: true };
      }
      const [, , ip, mask] = args;
      if (!ip || !mask || !isValidIp(ip) || !isValidMask(mask)) {
        return { output: '% Invalid IP address or mask.', mutated: false, error: true };
      }
      svi.ipv4 = { address: ip, mask };
      return { output: '', mutated: true };
    }
    return { output: '% Invalid SVI command.', mutated: false, error: true };
  }

  const phys = dev.interfaces[curIfName];
  if (!phys) return { output: '% Interface not found.', mutated: false, error: true };

  // Subinterface branch
  if (session.mode === 'config-subif' && session.currentSubif !== undefined) {
    const sub = phys.subinterfaces[session.currentSubif];
    if (!sub) return { output: '% Subinterface not found.', mutated: false, error: true };

    if (kw === 'shutdown') {
      sub.adminUp = isNo;
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (kw === 'description') {
      sub.description = isNo ? undefined : args.slice(1).join(' ');
      return { output: '', mutated: true };
    }
    if (kw === 'encapsulation') {
      if (isNo) {
        sub.dot1qVlan = undefined;
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      const dot1q = args[1]?.toLowerCase() ?? '';
      const vid = Number(args[2]);
      if (!dot1q || !'dot1q'.startsWith(dot1q) || !Number.isInteger(vid) || vid < 1 || vid > 4094) {
        return { output: '% Usage: encapsulation dot1Q <vlan-id>', mutated: false, error: true };
      }
      sub.dot1qVlan = vid;
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (kw === 'ip') {
      const subKw = matchKeyword(args[1] ?? '', ['address', 'helper-address']);
      if (subKw === 'address') {
        if (isNo) {
          sub.ipv4 = undefined;
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        const [, , ip, mask] = args;
        if (!ip || !mask || !isValidIp(ip) || !isValidMask(mask)) {
          return { output: '% Invalid IP address or mask.', mutated: false, error: true };
        }
        sub.ipv4 = { address: ip, mask };
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      if (subKw === 'helper-address') {
        const helperIp = args[2];
        if (!helperIp || !isValidIp(helperIp)) {
          return { output: '% Invalid helper IP address.', mutated: false, error: true };
        }
        if (isNo) {
          sub.helperAddresses = sub.helperAddresses.filter((h) => h !== helperIp);
        } else if (!sub.helperAddresses.includes(helperIp)) {
          sub.helperAddresses.push(helperIp);
        }
        return { output: '', mutated: true };
      }
    }
    return { output: '% Invalid subinterface command.', mutated: false, error: true };
  }

  // Physical interface branch
  if (kw === 'shutdown') {
    phys.adminUp = isNo;
    sim.convergeRouting();
    return { output: '', mutated: true };
  }
  if (kw === 'description') {
    phys.description = isNo ? undefined : args.slice(1).join(' ');
    return { output: '', mutated: true };
  }
  if (kw === 'ip') {
    const subKw = matchKeyword(args[1] ?? '', ['address', 'helper-address', 'ospf']);
    if (subKw === 'address') {
      if (dev.kind === 'switch') {
        return { output: '% L2 switchports do not take IP addresses (use interface Vlan<N>).', mutated: false, error: true };
      }
      if (isNo) {
        phys.ipv4 = undefined;
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      const [, , ip, mask] = args;
      if (!ip || !mask || !isValidIp(ip) || !isValidMask(mask)) {
        return { output: '% Invalid IP address or mask.', mutated: false, error: true };
      }
      phys.ipv4 = { address: ip, mask };
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (subKw === 'helper-address') {
      const helperIp = args[2];
      if (!helperIp || !isValidIp(helperIp)) {
        return { output: '% Invalid helper IP address.', mutated: false, error: true };
      }
      if (isNo) {
        phys.helperAddresses = phys.helperAddresses.filter((h) => h !== helperIp);
      } else if (!phys.helperAddresses.includes(helperIp)) {
        phys.helperAddresses.push(helperIp);
      }
      return { output: '', mutated: true };
    }
    if (subKw === 'ospf') {
      const oSub = matchKeyword(args[2] ?? '', ['network', 'priority', 'cost']);
      if (oSub === 'network') {
        if (isNo) {
          phys.ospf.networkType = 'broadcast';
        } else {
          const nt = matchKeyword(args[3] ?? '', ['point-to-point', 'broadcast']);
          if (!nt) return { output: '% Specify point-to-point or broadcast.', mutated: false, error: true };
          phys.ospf.networkType = nt as 'point-to-point' | 'broadcast';
        }
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      if (oSub === 'priority') {
        const pri = Number(args[3]);
        if (isNo) {
          phys.ospf.priority = 1;
        } else if (!Number.isInteger(pri) || pri < 0 || pri > 255) {
          return { output: '% Priority must be 0-255.', mutated: false, error: true };
        } else {
          phys.ospf.priority = pri;
        }
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      if (oSub === 'cost') {
        const cost = Number(args[3]);
        if (isNo) {
          phys.ospf.cost = 1;
        } else if (!Number.isInteger(cost) || cost < 1 || cost > 65535) {
          return { output: '% Cost must be 1-65535.', mutated: false, error: true };
        } else {
          phys.ospf.cost = cost;
        }
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
    }
  }

  if (kw === 'switchport') {
    if (!phys.switchport) {
      return { output: '% Command rejected: not a switchport.', mutated: false, error: true };
    }
    const sp = phys.switchport;
    const subKw = matchKeyword(args[1] ?? '', ['mode', 'access', 'trunk']);
    if (subKw === 'mode') {
      if (isNo) {
        sp.mode = 'access';
        return { output: '', mutated: true };
      }
      const modeVal = matchKeyword(args[2] ?? '', ['access', 'trunk']);
      if (!modeVal) return { output: '% Specify access or trunk.', mutated: false, error: true };
      sp.mode = modeVal as 'access' | 'trunk';
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (subKw === 'access') {
      if (args[2]?.toLowerCase() !== 'vlan') {
        return { output: '% Usage: switchport access vlan <id>', mutated: false, error: true };
      }
      if (isNo) {
        sp.accessVlan = 1;
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      const vid = Number(args[3]);
      if (!Number.isInteger(vid) || vid < 1 || vid > 4094) {
        return { output: '% Invalid VLAN ID.', mutated: false, error: true };
      }
      if (!dev.vlans[vid]) {
        dev.vlans[vid] = { id: vid, name: `VLAN${String(vid).padStart(4, '0')}` };
      }
      sp.accessVlan = vid;
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    if (subKw === 'trunk') {
      const tSub = matchKeyword(args[2] ?? '', ['allowed', 'native']);
      if (tSub === 'native') {
        if (args[3]?.toLowerCase() !== 'vlan') {
          return { output: '% Usage: switchport trunk native vlan <id>', mutated: false, error: true };
        }
        if (isNo) {
          sp.nativeVlan = 1;
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        const vid = Number(args[4]);
        if (!Number.isInteger(vid) || vid < 1 || vid > 4094) {
          return { output: '% Invalid VLAN ID.', mutated: false, error: true };
        }
        sp.nativeVlan = vid;
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
      if (tSub === 'allowed') {
        if (args[3]?.toLowerCase() !== 'vlan') {
          return { output: '% Usage: switchport trunk allowed vlan <list|add|remove|all>', mutated: false, error: true };
        }
        if (isNo) {
          sp.trunkAllowedVlans = 'all';
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        const spec = args[4]?.toLowerCase();
        if (!spec) return { output: '% Incomplete command.', mutated: false, error: true };
        if (spec === 'all') {
          sp.trunkAllowedVlans = 'all';
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        if (spec === 'none') {
          sp.trunkAllowedVlans = [];
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        if (spec === 'add' || spec === 'remove') {
          const list = parseVlanList(args[5] ?? '');
          if (!list) return { output: '% Invalid VLAN list.', mutated: false, error: true };
          const current =
            sp.trunkAllowedVlans === 'all'
              ? Object.keys(dev.vlans).map(Number)
              : [...sp.trunkAllowedVlans];
          if (spec === 'add') {
            sp.trunkAllowedVlans = Array.from(new Set([...current, ...list])).sort((a, b) => a - b);
          } else {
            sp.trunkAllowedVlans = current.filter((v) => !list.includes(v));
          }
          sim.convergeRouting();
          return { output: '', mutated: true };
        }
        const list = parseVlanList(spec);
        if (!list) return { output: '% Invalid VLAN list.', mutated: false, error: true };
        sp.trunkAllowedVlans = list;
        sim.convergeRouting();
        return { output: '', mutated: true };
      }
    }
  }

  return { output: '% Invalid interface command.', mutated: false, error: true };
}

function handleRouterOspfConfig(
  sim: NetworkSimulator,
  dev: Device,
  tokens: string[],
): CliResult {
  if (!dev.ospf) return { output: '% OSPF not initialized.', mutated: false, error: true };
  const isNo = tokens[0].toLowerCase() === 'no';
  const args = isNo ? tokens.slice(1) : tokens;
  if (args.length === 0) return { output: '% Incomplete command.', mutated: false, error: true };

  const kw = matchKeyword(args[0], ['router-id', 'network', 'passive-interface']);
  if (!kw) return { output: '% Invalid OSPF command.', mutated: false, error: true };

  if (kw === 'router-id') {
    if (isNo) {
      dev.ospf.routerId = undefined;
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    const rid = args[1];
    if (!rid || !isValidIp(rid)) {
      return { output: '% Invalid router-id.', mutated: false, error: true };
    }
    dev.ospf.routerId = rid;
    sim.convergeRouting();
    return { output: '', mutated: true };
  }

  if (kw === 'network') {
    if (args.length < 5 || args[3].toLowerCase() !== 'area') {
      return { output: '% Usage: network <ip> <wildcard> area <area-id>', mutated: false, error: true };
    }
    const [, net, wc, , areaStr] = args;
    const area = Number(areaStr);
    if (!isValidIp(net) || !isValidIp(wc) || !Number.isInteger(area) || area < 0) {
      return { output: '% Invalid network statement.', mutated: false, error: true };
    }
    if (isNo) {
      dev.ospf.networks = dev.ospf.networks.filter(
        (n) => !(n.network === net && n.wildcard === wc && n.area === area),
      );
      sim.convergeRouting();
      return { output: '', mutated: true };
    }
    const exists = dev.ospf.networks.some(
      (n) => n.network === net && n.wildcard === wc && n.area === area,
    );
    if (!exists) {
      dev.ospf.networks.push({ network: net, wildcard: wc, area });
    }
    sim.convergeRouting();
    return { output: '', mutated: true };
  }

  if (kw === 'passive-interface') {
    const ifName = canonicalizeInterfaceName(dev, args.slice(1));
    if (!ifName) return { output: '% Invalid interface.', mutated: false, error: true };
    if (isNo) {
      dev.ospf.passiveInterfaces = dev.ospf.passiveInterfaces.filter((i) => i !== ifName);
    } else if (!dev.ospf.passiveInterfaces.includes(ifName)) {
      dev.ospf.passiveInterfaces.push(ifName);
    }
    sim.convergeRouting();
    return { output: '', mutated: true };
  }

  return { output: '% Invalid OSPF command.', mutated: false, error: true };
}

function handleDhcpPoolConfig(
  dev: Device,
  session: IosSession,
  tokens: string[],
): CliResult {
  const poolName = session.currentDhcpPool;
  if (!poolName || !dev.dhcpPools[poolName]) {
    session.mode = 'config';
    return { output: '% Pool no longer exists.', mutated: false, error: true };
  }
  const pool = dev.dhcpPools[poolName];
  const isNo = tokens[0].toLowerCase() === 'no';
  const args = isNo ? tokens.slice(1) : tokens;
  if (args.length === 0) return { output: '% Incomplete command.', mutated: false, error: true };

  const kw = matchKeyword(args[0], ['network', 'default-router', 'dns-server']);
  if (!kw) return { output: '% Invalid DHCP pool command.', mutated: false, error: true };

  if (kw === 'network') {
    if (isNo) {
      pool.network = undefined;
      pool.mask = undefined;
      return { output: '', mutated: true };
    }
    const [, net, mask] = args;
    if (!net || !mask || !isValidIp(net) || !isValidMask(mask)) {
      return { output: '% Invalid network or subnet mask.', mutated: false, error: true };
    }
    pool.network = networkOf(net, mask);
    pool.mask = mask;
    return { output: '', mutated: true };
  }

  if (kw === 'default-router') {
    if (isNo) {
      pool.defaultRouter = undefined;
      return { output: '', mutated: true };
    }
    if (!args[1] || !isValidIp(args[1])) {
      return { output: '% Invalid default-router IP.', mutated: false, error: true };
    }
    pool.defaultRouter = args[1];
    return { output: '', mutated: true };
  }

  if (kw === 'dns-server') {
    if (isNo) {
      pool.dnsServer = undefined;
      return { output: '', mutated: true };
    }
    if (!args[1] || !isValidIp(args[1])) {
      return { output: '% Invalid DNS IP.', mutated: false, error: true };
    }
    pool.dnsServer = args[1];
    return { output: '', mutated: true };
  }

  return { output: '% Invalid DHCP pool command.', mutated: false, error: true };
}

function handleShowCommand(
  sim: NetworkSimulator,
  dev: Device,
  args: string[],
): CliResult {
  if (args.length === 0) {
    return { output: '% Incomplete show command.', mutated: false, error: true };
  }
  const sub = matchKeyword(args[0], [
    'running-config',
    'startup-config',
    'ip',
    'interfaces',
    'vlan',
    'mac',
    'arp',
  ]);
  if (!sub) return { output: '% Invalid show command.', mutated: false, error: true };

  if (sub === 'running-config') {
    return { output: generateRunningConfig(dev), mutated: false };
  }
  if (sub === 'startup-config') {
    return {
      output: dev.startupConfig || '% Startup-config is not present.',
      mutated: false,
    };
  }
  if (sub === 'arp') {
    const rows = ['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'];
    for (const a of dev.arpTable) {
      rows.push(
        `Internet  ${a.ip.padEnd(16)} 0          ${a.mac.padEnd(15)} ARPA   ${a.interfaceName}`,
      );
    }
    return { output: rows.join('\n'), mutated: false };
  }
  if (sub === 'mac') {
    const rows = ['          Mac Address Table', '-------------------------------------------', 'Vlan    Mac Address       Type        Ports', '----    -----------       --------    -----'];
    for (const m of dev.macTable) {
      rows.push(
        `${String(m.vlan).padStart(4)}    ${m.mac.padEnd(17)} ${m.type.toUpperCase().padEnd(11)} ${m.port}`,
      );
    }
    return { output: rows.join('\n'), mutated: false };
  }
  if (sub === 'vlan') {
    const rows = ['VLAN Name                             Status    Ports', '---- -------------------------------- --------- -------------------------------'];
    const vids = Object.keys(dev.vlans).map(Number).sort((a, b) => a - b);
    for (const vid of vids) {
      const v = dev.vlans[vid];
      const ports = Object.values(dev.interfaces)
        .filter((i) => i.switchport?.mode === 'access' && i.switchport.accessVlan === vid)
        .map((i) => i.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi'));
      rows.push(`${String(vid).padEnd(4)} ${v.name.padEnd(32)} active    ${ports.join(', ')}`);
    }
    return { output: rows.join('\n'), mutated: false };
  }
  if (sub === 'interfaces') {
    const opt = matchKeyword(args[1] ?? '', ['status', 'trunk']);
    if (opt === 'trunk') {
      const rows = ['Port        Mode         Encapsulation  Status        Native vlan'];
      const allowRows = ['', 'Port        Vlans allowed on trunk'];
      for (const iface of Object.values(dev.interfaces)) {
        if (iface.switchport?.mode === 'trunk') {
          const st = sim.getInterfaceLinkStatus(dev.id, iface.name);
          const short = iface.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
          rows.push(
            `${short.padEnd(11)} on           802.1q         ${(st.status === 'up' ? 'trunking' : st.status).padEnd(13)} ${iface.switchport.nativeVlan}`,
          );
          const allow =
            iface.switchport.trunkAllowedVlans === 'all'
              ? '1-4094'
              : iface.switchport.trunkAllowedVlans.join(',');
          allowRows.push(`${short.padEnd(11)} ${allow}`);
        }
      }
      return { output: [...rows, ...allowRows].join('\n'), mutated: false };
    }
    // status
    const rows = ['Port         Name               Status       Vlan       Duplex  Speed Type'];
    for (const iface of Object.values(dev.interfaces)) {
      const st = sim.getInterfaceLinkStatus(dev.id, iface.name);
      const short = iface.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      const statusText =
        st.status === 'up' ? 'connected' : st.status === 'admin-down' ? 'disabled' : 'notconnect';
      const vlanCol =
        iface.switchport?.mode === 'trunk'
          ? 'trunk'
          : iface.switchport
            ? String(iface.switchport.accessVlan)
            : 'routed';
      rows.push(
        `${short.padEnd(12)} ${(iface.description ?? '').slice(0, 18).padEnd(18)} ${statusText.padEnd(12)} ${vlanCol.padEnd(10)} auto    auto  10/100/1000`,
      );
    }
    return { output: rows.join('\n'), mutated: false };
  }

  if (sub === 'ip') {
    const ipSub = matchKeyword(args[1] ?? '', ['interface', 'route', 'ospf', 'dhcp']);
    if (ipSub === 'interface') {
      const rows = ['Interface                  IP-Address      OK? Method Status                Protocol'];
      for (const iface of Object.values(dev.interfaces)) {
        const st = sim.getInterfaceLinkStatus(dev.id, iface.name);
        const statusStr = st.status === 'admin-down' ? 'administratively down' : st.status;
        rows.push(
          `${iface.name.padEnd(26)} ${(iface.ipv4?.address ?? 'unassigned').padEnd(15)} YES manual ${statusStr.padEnd(21)} ${st.lineProtocol}`,
        );
        for (const subIf of Object.values(iface.subinterfaces)) {
          const sSt = sim.getInterfaceLinkStatus(dev.id, subIf.name);
          const sStatusStr = sSt.status === 'admin-down' ? 'administratively down' : sSt.status;
          rows.push(
            `${subIf.name.padEnd(26)} ${(subIf.ipv4?.address ?? 'unassigned').padEnd(15)} YES manual ${sStatusStr.padEnd(21)} ${sSt.lineProtocol}`,
          );
        }
      }
      for (const svi of Object.values(dev.svis)) {
        const sSt = sim.getInterfaceLinkStatus(dev.id, svi.name);
        const sStatusStr = sSt.status === 'admin-down' ? 'administratively down' : sSt.status;
        rows.push(
          `${svi.name.padEnd(26)} ${(svi.ipv4?.address ?? 'unassigned').padEnd(15)} YES manual ${sStatusStr.padEnd(21)} ${sSt.lineProtocol}`,
        );
      }
      return { output: rows.join('\n'), mutated: false };
    }
    if (ipSub === 'route') {
      const rib = computeRib(sim, dev);
      const rows = [
        'Codes: L - local, C - connected, S - static, O - OSPF',
        '',
      ];
      for (const r of rib) {
        if (r.code === 'C' || r.code === 'L') {
          rows.push(`${r.code}    ${r.destination}/${r.cidr} is directly connected, ${r.exitInterface}`);
        } else {
          const via = r.nextHop ? `via ${r.nextHop}` : `is directly connected`;
          rows.push(
            `${r.code}    ${r.destination}/${r.cidr} [${r.adminDistance}/${r.metric}] ${via}, ${r.exitInterface ?? ''}`,
          );
        }
      }
      return { output: rows.join('\n'), mutated: false };
    }
    if (ipSub === 'ospf') {
      const oSub = matchKeyword(args[2] ?? '', ['neighbor', 'database']);
      if (oSub === 'database') {
        const rows = [`            OSPF Router with ID (${dev.ospf?.routerId ?? 'none'})`, ''];
        for (const lsa of Object.values(dev.ospfLsdb)) {
          rows.push(`Router Link States (Area 0): Link ID=${lsa.routerId}, Seq=${lsa.seq}, Links=${lsa.links.length}, Stubs=${lsa.stubNetworks.length}`);
        }
        return { output: rows.join('\n'), mutated: false };
      }
      const rows = ['Neighbor ID     Pri   State           Dead Time   Address         Interface'];
      for (const n of dev.ospfNeighbors) {
        const fullState = n.role === 'P2P' ? `${n.state}/  -` : `${n.state}/${n.role}`;
        rows.push(
          `${n.routerId.padEnd(15)} ${String(n.priority).padEnd(5)} ${fullState.padEnd(15)} 00:00:38    ${n.peerIp.padEnd(15)} ${n.interfaceName}`,
        );
      }
      return { output: rows.join('\n'), mutated: false };
    }
    if (ipSub === 'dhcp') {
      const rows = ['IP address       Client-ID/Hardware address   Pool'];
      for (const l of dev.dhcpLeases) {
        rows.push(`${l.ip.padEnd(16)} ${l.mac.padEnd(28)} ${l.poolName}`);
      }
      return { output: rows.join('\n'), mutated: false };
    }
  }

  return { output: '% Invalid show command.', mutated: false, error: true };
}
