import type { Device, DeviceKind, InterfaceState, TopologyState } from './types';

function hashStr(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function deterministicMac(seed: string): string {
  const h1 = hashStr(seed);
  const h2 = hashStr(`${seed}:mac2`);
  const bytes = [
    0x02, // locally administered unicast
    (h1 >>> 16) & 0xff,
    (h1 >>> 8) & 0xff,
    h1 & 0xff,
    (h2 >>> 8) & 0xff,
    h2 & 0xff,
  ];
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(':');
}

function makeRouterInterface(deviceId: string, name: string): InterfaceState {
  return {
    name,
    mac: deterministicMac(`${deviceId}:${name}`),
    adminUp: false, // Cisco IOS routers default physical interfaces to shutdown
    subinterfaces: {},
    ospf: { networkType: 'broadcast', priority: 1, cost: 1 },
    helperAddresses: [],
  };
}

function makeSwitchInterface(deviceId: string, name: string): InterfaceState {
  return {
    name,
    mac: deterministicMac(`${deviceId}:${name}`),
    adminUp: true, // Cisco IOS switches default ports to no shutdown
    subinterfaces: {},
    switchport: {
      mode: 'access',
      accessVlan: 1,
      trunkAllowedVlans: 'all',
      nativeVlan: 1,
    },
    ospf: { networkType: 'broadcast', priority: 1, cost: 1 },
    helperAddresses: [],
  };
}

function makePcInterface(deviceId: string, name: string): InterfaceState {
  return {
    name,
    mac: deterministicMac(`${deviceId}:${name}`),
    adminUp: true,
    subinterfaces: {},
    ospf: { networkType: 'broadcast', priority: 1, cost: 1 },
    helperAddresses: [],
  };
}

export function createDevice(
  kind: DeviceKind,
  id: string,
  name: string,
  x = 120,
  y = 120,
): Device {
  const interfaces: Record<string, InterfaceState> = {};

  if (kind === 'router') {
    for (let i = 0; i < 4; i++) {
      const port = `GigabitEthernet0/${i}`;
      interfaces[port] = makeRouterInterface(id, port);
    }
  } else if (kind === 'switch') {
    for (let i = 1; i <= 8; i++) {
      const port = `FastEthernet0/${i}`;
      interfaces[port] = makeSwitchInterface(id, port);
    }
    for (let i = 1; i <= 2; i++) {
      const port = `GigabitEthernet0/${i}`;
      interfaces[port] = makeSwitchInterface(id, port);
    }
  } else {
    interfaces['eth0'] = makePcInterface(id, 'eth0');
  }

  return {
    id,
    name,
    kind,
    x,
    y,
    interfaces,
    vlans:
      kind === 'switch'
        ? { 1: { id: 1, name: 'default' } }
        : {},
    svis:
      kind === 'switch'
        ? {
            1: {
              vlanId: 1,
              name: 'Vlan1',
              adminUp: false,
              mac: deterministicMac(`${id}:Vlan1`),
            },
          }
        : {},
    macTable: [],
    arpTable: [],
    staticRoutes: [],
    ospfNeighbors: [],
    ospfLsdb: {},
    ospfRoutes: [],
    dhcpPools: {},
    dhcpExcluded: [],
    dhcpLeases: [],
    startupConfig: '',
  };
}

export function createEmptyTopology(id = 'lab-1', name = 'Untitled Lab'): TopologyState {
  return {
    version: 1,
    id,
    name,
    devices: {},
    links: [],
  };
}
