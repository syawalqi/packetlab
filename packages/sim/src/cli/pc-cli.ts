import { isValidIp, isValidMask } from '../model/ip';
import type { Device } from '../model/types';
import type { NetworkSimulator } from '../engine/simulator';
import type { CliResult } from './ios-parser';

export function getPcPrompt(device: Device): string {
  return `${device.name}>`;
}

export function isReadOnlyPcCommand(line: string): boolean {
  const tokens = line.trim().split(/\s+/);
  const first = (tokens[0] ?? '').toLowerCase();
  return (
    !first ||
    first === '?' ||
    first === 'help' ||
    first === 'ipconfig' ||
    first === 'show' ||
    first === 'arp'
  );
}

export function executePcCommand(
  sim: NetworkSimulator,
  deviceId: string,
  rawInput: string,
): CliResult {
  const dev = sim.state.devices[deviceId];
  if (!dev || dev.kind !== 'pc') {
    return { output: '% PC device not found.', mutated: false, error: true };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) return { output: '', mutated: false };
  const tokens = trimmed.split(/\s+/);
  const cmd = tokens[0].toLowerCase();

  if (cmd === '?' || cmd === 'help') {
    return {
      output: [
        'PC Commands:',
        '  ip <address> <mask> [gateway]   Configure static IPv4 address',
        '  ip dhcp                         Request address via DHCP',
        '  ping <ip> [count]               Send ICMP echo requests',
        '  traceroute <ip>                 Trace L3 hops to destination',
        '  show ip | ipconfig              Display IPv4 configuration',
        '  arp -a                          Display ARP cache',
        '  clear arp                       Clear ARP cache',
      ].join('\n'),
      mutated: false,
    };
  }

  if (cmd === 'ipconfig' || (cmd === 'show' && tokens[1]?.toLowerCase() === 'ip')) {
    const eth = dev.interfaces['eth0'];
    const st = sim.getInterfaceLinkStatus(dev.id, 'eth0');
    return {
      output: [
        `Host: ${dev.name} (${eth?.mac ?? 'no-nic'}) [link: ${st.status}/${st.lineProtocol}]`,
        `  IP Address      : ${eth?.ipv4?.address ?? 'unassigned'}${eth?.dhcpClient ? ' (DHCP)' : ''}`,
        `  Subnet Mask     : ${eth?.ipv4?.mask ?? 'unassigned'}`,
        `  Default Gateway : ${dev.defaultGateway ?? 'none'}`,
      ].join('\n'),
      mutated: false,
    };
  }

  if (cmd === 'arp') {
    if (dev.arpTable.length === 0) {
      return { output: 'No ARP entries found.', mutated: false };
    }
    const rows = ['Internet Address      Physical Address      Type'];
    for (const a of dev.arpTable) {
      rows.push(`${a.ip.padEnd(21)} ${a.mac.padEnd(21)} ${a.type}`);
    }
    return { output: rows.join('\n'), mutated: false };
  }

  if (cmd === 'clear' && tokens[1]?.toLowerCase() === 'arp') {
    dev.arpTable = [];
    return { output: 'ARP cache cleared.', mutated: true };
  }

  if (cmd === 'ip') {
    if (tokens[1]?.toLowerCase() === 'dhcp') {
      const res = sim.dhcpRenew(dev.id);
      return {
        output: res.lines.join('\n'),
        mutated: res.success,
        error: !res.success,
        trace: res.trace,
      };
    }

    const [, addr, mask, gw] = tokens;
    if (!addr || !mask || !isValidIp(addr) || !isValidMask(mask)) {
      return { output: '% Usage: ip <address> <mask> [gateway] | ip dhcp', mutated: false, error: true };
    }
    if (gw && !isValidIp(gw)) {
      return { output: '% Invalid gateway IP address.', mutated: false, error: true };
    }
    const eth = dev.interfaces['eth0'];
    if (!eth) return { output: '% NIC eth0 not found.', mutated: false, error: true };
    eth.ipv4 = { address: addr, mask };
    eth.dhcpClient = false;
    dev.defaultGateway = gw;
    dev.arpTable = [];
    return {
      output: `Configured ${addr} ${mask}${gw ? ` gw ${gw}` : ''}`,
      mutated: true,
    };
  }

  if (cmd === 'ping') {
    const target = tokens[1];
    const count = tokens[2] ? Math.max(1, Math.min(10, Number(tokens[2]) || 4)) : 4;
    if (!target || !isValidIp(target)) {
      return { output: '% Usage: ping <ip> [count]', mutated: false, error: true };
    }
    const res = sim.ping(dev.id, target, count);
    return {
      output: res.lines.join('\n'),
      mutated: true,
      trace: res.trace,
    };
  }

  if (cmd === 'traceroute') {
    const target = tokens[1];
    if (!target || !isValidIp(target)) {
      return { output: '% Usage: traceroute <ip>', mutated: false, error: true };
    }
    const res = sim.traceroute(dev.id, target, 16);
    return {
      output: res.lines.join('\n'),
      mutated: true,
      trace: res.trace,
    };
  }

  return { output: `% Unknown command "${tokens[0]}". Type "help".`, mutated: false, error: true };
}
