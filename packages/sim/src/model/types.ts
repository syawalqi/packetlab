/**
 * Core data structures for PacketLab network topology, devices, packets, CLI, and grading.
 */

export type DeviceKind = 'router' | 'switch' | 'pc';

export interface InterfaceLinkStatus {
  status: 'up' | 'down' | 'admin-down';
  lineProtocol: 'up' | 'down';
}

export interface SwitchportConfig {
  mode: 'access' | 'trunk';
  accessVlan: number;
  trunkAllowedVlans: number[] | 'all';
  nativeVlan: number;
}

export interface SubinterfaceState {
  id: number;
  name: string;
  adminUp: boolean;
  description?: string;
  dot1qVlan?: number;
  ipv4?: { address: string; mask: string };
  helperAddresses: string[];
}

export interface OspfInterfaceConfig {
  networkType: 'point-to-point' | 'broadcast';
  priority: number;
  cost: number;
  passive?: boolean;
}

export interface InterfaceState {
  name: string;
  mac: string;
  adminUp: boolean;
  description?: string;
  ipv4?: { address: string; mask: string };
  subinterfaces: Record<number, SubinterfaceState>;
  switchport?: SwitchportConfig;
  ospf: OspfInterfaceConfig;
  helperAddresses: string[];
  dhcpClient?: boolean;
}

export type OspfNeighborState =
  | 'Down'
  | 'Init'
  | '2-Way'
  | 'ExStart'
  | 'Exchange'
  | 'Loading'
  | 'Full';

export type OspfRole = 'DR' | 'BDR' | 'DROther' | 'P2P';

export interface OspfNeighbor {
  routerId: string;
  interfaceName: string;
  peerIp: string;
  peerDeviceId: string;
  peerInterfaceName: string;
  state: OspfNeighborState;
  role: OspfRole;
  priority: number;
  transitions: OspfNeighborState[];
  lsrPending: string[];
  master?: boolean;
}

export interface OspfNetworkStmt {
  network: string;
  wildcard: string;
  area: number;
}

export interface OspfConfig {
  processId: number;
  routerId?: string;
  networks: OspfNetworkStmt[];
  passiveInterfaces: string[];
}

export interface RouterLsaLink {
  type: 'stub' | 'router' | 'transit';
  id: string;
  data: string;
  metric: number;
}

export interface RouterLsa {
  routerId: string;
  seq: number;
  links: RouterLsaLink[];
  stubNetworks: Array<{
    network: string;
    mask: string;
    metric: number;
  }>;
}

export interface DhcpPool {
  name: string;
  network?: string;
  mask?: string;
  defaultRouter?: string;
  dnsServer?: string;
}

export interface DhcpLease {
  ip: string;
  mask: string;
  defaultRouter?: string;
  dnsServer?: string;
  mac: string;
  poolName: string;
  clientDeviceId?: string;
}

export interface ExcludedRange {
  low: string;
  high: string;
}

export interface StaticRoute {
  destination: string;
  mask: string;
  nextHop?: string;
  exitInterface?: string;
  adminDistance: number;
}

export type RouteCode = 'C' | 'L' | 'S' | 'O';

export interface RibEntry {
  code: RouteCode;
  destination: string;
  mask: string;
  cidr: number;
  nextHop?: string;
  exitInterface?: string;
  adminDistance: number;
  metric: number;
}

export interface MacEntry {
  mac: string;
  vlan: number;
  port: string;
  type: 'dynamic' | 'static';
}

export interface ArpEntry {
  ip: string;
  mac: string;
  interfaceName: string;
  type: 'dynamic' | 'static';
}

export interface VlanEntry {
  id: number;
  name: string;
}

export interface SviState {
  vlanId: number;
  name: string;
  adminUp: boolean;
  ipv4?: { address: string; mask: string };
  mac: string;
}

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  x: number;
  y: number;
  interfaces: Record<string, InterfaceState>;
  vlans: Record<number, VlanEntry>;
  svis: Record<number, SviState>;
  defaultGateway?: string;
  macTable: MacEntry[];
  arpTable: ArpEntry[];
  staticRoutes: StaticRoute[];
  ospf?: OspfConfig;
  ospfNeighbors: OspfNeighbor[];
  ospfLsdb: Record<string, RouterLsa>;
  ospfRoutes: RibEntry[];
  dhcpPools: Record<string, DhcpPool>;
  dhcpExcluded: ExcludedRange[];
  dhcpLeases: DhcpLease[];
  startupConfig: string;
}

export interface Link {
  id: string;
  aDeviceId: string;
  aPort: string;
  bDeviceId: string;
  bPort: string;
}

export type DiagnosticCode =
  | 'L2_LOOP_DETECTED'
  | 'FRAME_HOP_LIMIT_EXCEEDED'
  | 'EVENT_LIMIT_EXCEEDED';

export interface SimDiagnostic {
  code: DiagnosticCode;
  message: string;
  deviceId?: string;
  port?: string;
  vlanId?: number;
}

export interface PacketTraceEvent {
  seq: number;
  timeMs: number;
  protocol: 'ARP' | 'ICMP' | 'DHCP' | 'OSPF' | 'ETH';
  summary: string;
  fromDeviceId: string;
  fromPort: string;
  toDeviceId: string;
  toPort: string;
  vlanId?: number;
  srcIp?: string;
  dstIp?: string;
  dropped?: boolean;
  dropReason?: string;
}

export type RubricCheck =
  | {
      id: string;
      description: string;
      points?: number;
      type: 'ping_succeeds';
      fromDevice: string;
      targetIp: string;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'ping_fails';
      fromDevice: string;
      targetIp: string;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'traceroute_hops';
      fromDevice: string;
      targetIp: string;
      expectedHops: string[];
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'dhcp_lease';
      device: string;
      expectedSubnet?: string;
      expectedMask?: string;
      expectedGateway?: string;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'vlan_exists';
      device: string;
      vlanId: number;
      name?: string;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'port_mode';
      device: string;
      port: string;
      mode: 'access' | 'trunk';
      accessVlan?: number;
      allowedVlansContains?: number[];
      nativeVlan?: number;
      requireUp?: boolean;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'route_exists';
      device: string;
      destination: string;
      mask: string;
      code?: RouteCode;
      nextHop?: string;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'ospf_neighbor';
      device: string;
      peerRouterId: string;
      expectedState: OspfNeighborState;
    }
  | {
      id: string;
      description: string;
      points?: number;
      type: 'config_contains';
      device: string;
      pattern: string;
    };

export interface LabTask {
  title: string;
  description: string;
  objectives: string[];
  hints: string[];
  checks: RubricCheck[];
}

export interface CheckResult {
  id: string;
  description: string;
  passed: boolean;
  points: number;
  earned: number;
  evidence: string;
  traceCount?: number;
}

export interface GradeResult {
  passed: boolean;
  score: number;
  maxScore: number;
  percentage: number;
  sourceRevision: number;
  isolated: true;
  checks: CheckResult[];
}

export interface ProbeResult {
  kind: 'ping' | 'traceroute' | 'dhcp_renew';
  success: boolean;
  sourceRevision: number;
  isolated: boolean;
  summary: string;
  hops?: string[];
  assignedIp?: string;
  assignedMask?: string;
  assignedGateway?: string;
  trace: PacketTraceEvent[];
  diagnostics: SimDiagnostic[];
}

export interface TopologyState {
  version: 1;
  id: string;
  name: string;
  devices: Record<string, Device>;
  links: Link[];
  labTask?: LabTask;
}
