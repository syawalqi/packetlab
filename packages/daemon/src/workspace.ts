import fs from 'node:fs';
import path from 'node:path';
import {
  NetworkSimulator,
  applyRunningConfig,
  canonicalizeInterfaceName,
  completeIosInput,
  computeRib,
  createDevice,
  createEmptyTopology,
  createIosSession,
  executeIosCommand,
  executePcCommand,
  generateRunningConfig,
  getIosPrompt,
  getPcPrompt,
  gradeTopology,
  isReadOnlyIosCommand,
  isReadOnlyPcCommand,
  type Device,
  type DeviceKind,
  type GradeResult,
  type IosMode,
  type IosSession,
  type LabTask,
  type PacketTraceEvent,
  type ProbeResult,
  type TopologyState,
} from '@packetlab/sim';
import { resolveLabsDirs } from './paths';

export type Actor = 'human' | 'agent';

export class WorkspaceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export type TopologyEditOp =
  | {
      op: 'add_device';
      id?: string;
      kind: DeviceKind;
      name: string;
      x?: number;
      y?: number;
    }
  | { op: 'remove_device'; device: string }
  | { op: 'move_device'; device: string; x: number; y: number }
  | { op: 'rename_device'; device: string; name: string }
  | {
      op: 'connect';
      fromDevice: string;
      fromPort: string;
      toDevice: string;
      toPort: string;
    }
  | { op: 'disconnect'; linkId?: string; device?: string; port?: string }
  | { op: 'apply_config'; device: string; config: string }
  | { op: 'reset_device'; device: string };

export interface WorkspaceEvent {
  type:
    | 'topology_changed'
    | 'device_config_changed'
    | 'packet_trace'
    | 'lab_updated'
    | 'grade_result';
  sessionId: string;
  revision: number;
  actor: Actor;
  payload: unknown;
}

export interface WorkspaceSnapshot {
  sessionId: string;
  revision: number;
  filePath?: string;
  dirty: boolean;
  lastGrade?: GradeResult;
  topology: TopologyState;
  linkStates: Record<string, { status: 'up' | 'down' | 'admin-down'; lineProtocol: 'up' | 'down' }>;
}

export interface SavedLabFile {
  format: 'packetlab-v1';
  topology: TopologyState;
}

export interface CliHistoryEntry {
  seq: number;
  timestamp: string;
  deviceId: string;
  deviceName: string;
  actor: Actor;
  promptBefore: string;
  command: string;
  output: string;
  error: boolean;
  mutated: boolean;
  promptAfter: string;
}

const MAX_CLI_HISTORY_PER_DEVICE = 200;

export class WorkspaceManager {
  public sessionId = 'default';
  public revision = 1;
  public filePath?: string;
  public dirty = false;
  public lastGrade?: GradeResult;
  public sim: NetworkSimulator;

  private iosSessions = new Map<string, IosSession>();
  private cliHistory = new Map<string, CliHistoryEntry[]>();
  private cliSeq = 0;
  private listeners = new Set<(ev: WorkspaceEvent) => void>();

  constructor(initialTopology?: TopologyState) {
    this.sim = new NetworkSimulator(initialTopology ?? createEmptyTopology('default', 'New Practice Lab'));
  }

  public subscribe(fn: (ev: WorkspaceEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(type: WorkspaceEvent['type'], actor: Actor, payload: unknown): void {
    const ev: WorkspaceEvent = {
      type,
      sessionId: this.sessionId,
      revision: this.revision,
      actor,
      payload,
    };
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        // Ignore broken listener
      }
    }
  }

  private checkExpectedRevision(expectedRevision?: number): void {
    if (expectedRevision !== undefined && expectedRevision !== this.revision) {
      throw new WorkspaceError(
        'CONFLICT',
        `Revision conflict: expected ${expectedRevision}, current is ${this.revision}`,
        { expected_revision: expectedRevision, current_revision: this.revision },
      );
    }
  }

  private computeAllLinkStates(): WorkspaceSnapshot['linkStates'] {
    const out: WorkspaceSnapshot['linkStates'] = {};
    for (const dev of Object.values(this.sim.state.devices)) {
      for (const portName of Object.keys(dev.interfaces)) {
        out[`${dev.id}:${portName}`] = this.sim.getInterfaceLinkStatus(dev.id, portName);
      }
    }
    return out;
  }

  public getSnapshot(): WorkspaceSnapshot {
    return {
      sessionId: this.sessionId,
      revision: this.revision,
      filePath: this.filePath,
      dirty: this.dirty,
      lastGrade: this.lastGrade,
      topology: structuredClone(this.sim.state),
      linkStates: this.computeAllLinkStates(),
    };
  }

  public listLabs(): {
    active: {
      sessionId: string;
      name: string;
      revision: number;
      filePath?: string;
      deviceCount: number;
      linkCount: number;
    };
    savedLabs: Array<{ name: string; path: string; title?: string }>;
  } {
    const savedLabs: Array<{ name: string; path: string; title?: string }> = [];
    const seen = new Set<string>();

    for (const dir of resolveLabsDirs()) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.pktlab.json')) continue;
        const full = path.join(dir, entry);
        if (seen.has(full)) continue;
        seen.add(full);
        let title: string | undefined;
        try {
          const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
          title = raw.topology?.labTask?.title ?? raw.topology?.name ?? raw.name;
        } catch {
          // ignore unreadable metadata
        }
        savedLabs.push({ name: entry, path: full, title });
      }
    }

    return {
      active: {
        sessionId: this.sessionId,
        name: this.sim.state.name,
        revision: this.revision,
        filePath: this.filePath,
        deviceCount: Object.keys(this.sim.state.devices).length,
        linkCount: this.sim.state.links.length,
      },
      savedLabs,
    };
  }

  public createLab(
    params: { name?: string; template?: string; labTask?: LabTask } = {},
    actor: Actor = 'agent',
  ): WorkspaceSnapshot {
    if (params.template) {
      const candidatePath = path.isAbsolute(params.template)
        ? params.template
        : this.findTemplatePath(params.template);
      if (!candidatePath) {
        throw new WorkspaceError('FILE_NOT_FOUND', `Lab template "${params.template}" not found`);
      }
      return this.openLab(candidatePath, actor, true);
    }

    const id = `lab-${Date.now()}`;
    const topo = createEmptyTopology(id, params.name ?? 'Practice Lab');
    if (params.labTask) {
      topo.labTask = structuredClone(params.labTask);
      topo.name = params.labTask.title || topo.name;
    }
    this.sim = new NetworkSimulator(topo);
    this.iosSessions.clear();
    this.cliHistory.clear();
    this.filePath = undefined;
    this.dirty = false;
    this.lastGrade = undefined;
    this.revision++;
    const snap = this.getSnapshot();
    this.emit('topology_changed', actor, snap);
    return snap;
  }

  private findTemplatePath(template: string): string | null {
    const filename = template.endsWith('.pktlab.json') ? template : `${template}.pktlab.json`;
    for (const dir of resolveLabsDirs()) {
      const p = path.join(dir, filename);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  public openLab(filePath: string, actor: Actor = 'agent', asTemplate = false): WorkspaceSnapshot {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new WorkspaceError('FILE_NOT_FOUND', `Lab file not found: ${resolved}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    } catch (err) {
      throw new WorkspaceError('LOAD_FAILED', `Failed to parse lab JSON: ${String(err)}`);
    }
    const obj = parsed as Partial<SavedLabFile> & Partial<TopologyState>;
    const topo: TopologyState | undefined = obj.topology ?? (obj.devices ? (obj as TopologyState) : undefined);
    if (!topo || !topo.devices || !Array.isArray(topo.links)) {
      throw new WorkspaceError('LOAD_FAILED', `Invalid PacketLab file structure in ${resolved}`);
    }

    this.sim = new NetworkSimulator(topo);
    this.sim.convergeRouting();
    this.iosSessions.clear();
    this.cliHistory.clear();
    this.filePath = asTemplate ? undefined : resolved;
    this.dirty = false;
    this.lastGrade = undefined;
    this.revision++;
    const snap = this.getSnapshot();
    this.emit('topology_changed', actor, snap);
    return snap;
  }

  public saveLab(filePath?: string): { path: string; revision: number } {
    const target = filePath ? path.resolve(filePath) : this.filePath;
    if (!target) {
      throw new WorkspaceError('INVALID_PARAMS', 'No file path specified and workspace has no saved path yet');
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const payload: SavedLabFile = {
      format: 'packetlab-v1',
      topology: this.sim.state,
    };
    fs.writeFileSync(target, JSON.stringify(payload, null, 2), 'utf8');
    this.filePath = target;
    this.dirty = false;
    return { path: target, revision: this.revision };
  }

  public inspectTopology() {
    const devices = Object.values(this.sim.state.devices).map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      x: d.x,
      y: d.y,
      ports: Object.keys(d.interfaces).map((port) => {
        const iface = d.interfaces[port];
        const st = this.sim.getInterfaceLinkStatus(d.id, port);
        return {
          name: port,
          status: st.status,
          lineProtocol: st.lineProtocol,
          ipv4: iface.ipv4,
          mode: iface.switchport?.mode,
          accessVlan: iface.switchport?.accessVlan,
        };
      }),
    }));

    return {
      sessionId: this.sessionId,
      name: this.sim.state.name,
      revision: this.revision,
      filePath: this.filePath,
      devices,
      links: this.sim.state.links.map((l) => ({
        ...l,
        aStatus: this.sim.getInterfaceLinkStatus(l.aDeviceId, l.aPort),
        bStatus: this.sim.getInterfaceLinkStatus(l.bDeviceId, l.bPort),
      })),
      labTask: this.sim.state.labTask ?? null,
    };
  }

  public editTopology(
    ops: TopologyEditOp[],
    opts: { expected_revision?: number; actor?: Actor } = {},
  ): WorkspaceSnapshot {
    this.checkExpectedRevision(opts.expected_revision);
    const actor = opts.actor ?? 'agent';

    // Apply atomically on a clone first!
    const staged = this.sim.clone();

    for (const op of ops) {
      switch (op.op) {
        case 'add_device': {
          const baseId = (op.id ?? op.name).trim();
          if (!baseId) throw new WorkspaceError('INVALID_PARAMS', 'Device id/name required');
          if (staged.state.devices[baseId] || staged.findDevice(op.name)) {
            throw new WorkspaceError('ALREADY_EXISTS', `Device "${baseId}" or "${op.name}" already exists`);
          }
          staged.state.devices[baseId] = createDevice(
            op.kind,
            baseId,
            op.name,
            op.x ?? 180,
            op.y ?? 180,
          );
          break;
        }

        case 'remove_device': {
          const dev = staged.findDevice(op.device);
          if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
          delete staged.state.devices[dev.id];
          staged.state.links = staged.state.links.filter(
            (l) => l.aDeviceId !== dev.id && l.bDeviceId !== dev.id,
          );
          break;
        }

        case 'move_device': {
          const dev = staged.findDevice(op.device);
          if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
          dev.x = op.x;
          dev.y = op.y;
          break;
        }

        case 'rename_device': {
          const dev = staged.findDevice(op.device);
          if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
          dev.name = op.name;
          break;
        }

        case 'connect': {
          const a = staged.findDevice(op.fromDevice);
          const b = staged.findDevice(op.toDevice);
          if (!a) throw new WorkspaceError('NOT_FOUND', `Device "${op.fromDevice}" not found`);
          if (!b) throw new WorkspaceError('NOT_FOUND', `Device "${op.toDevice}" not found`);
          if (a.id === b.id) {
            throw new WorkspaceError('INVALID_PARAMS', 'Cannot connect a device to itself');
          }
          const aPort = canonicalizeInterfaceName(a, [op.fromPort]) ?? op.fromPort;
          const bPort = canonicalizeInterfaceName(b, [op.toPort]) ?? op.toPort;
          if (!a.interfaces[aPort]) {
            throw new WorkspaceError('NOT_FOUND', `Port "${op.fromPort}" not found on ${a.name}`);
          }
          if (!b.interfaces[bPort]) {
            throw new WorkspaceError('NOT_FOUND', `Port "${op.toPort}" not found on ${b.name}`);
          }
          if (staged.getLinkPeer(a.id, aPort)) {
            throw new WorkspaceError('PORT_BUSY', `${a.name}:${aPort} is already connected`);
          }
          if (staged.getLinkPeer(b.id, bPort)) {
            throw new WorkspaceError('PORT_BUSY', `${b.name}:${bPort} is already connected`);
          }
          const linkId = `link-${a.id}-${aPort.replace(/\//g, '_')}-${b.id}-${bPort.replace(/\//g, '_')}`;
          staged.state.links.push({
            id: linkId,
            aDeviceId: a.id,
            aPort,
            bDeviceId: b.id,
            bPort,
          });
          break;
        }

        case 'disconnect': {
          if (op.linkId) {
            const idx = staged.state.links.findIndex((l) => l.id === op.linkId);
            if (idx < 0) throw new WorkspaceError('NOT_FOUND', `Link "${op.linkId}" not found`);
            staged.state.links.splice(idx, 1);
          } else if (op.device && op.port) {
            const dev = staged.findDevice(op.device);
            if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
            const port = canonicalizeInterfaceName(dev, [op.port]) ?? op.port;
            const before = staged.state.links.length;
            staged.state.links = staged.state.links.filter(
              (l) =>
                !(
                  (l.aDeviceId === dev.id && l.aPort === port) ||
                  (l.bDeviceId === dev.id && l.bPort === port)
                ),
            );
            if (staged.state.links.length === before) {
              throw new WorkspaceError('NOT_FOUND', `No link connected on ${dev.name}:${port}`);
            }
          } else {
            throw new WorkspaceError('INVALID_PARAMS', 'Provide linkId or (device, port) to disconnect');
          }
          break;
        }

        case 'apply_config': {
          const dev = staged.findDevice(op.device);
          if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
          if (dev.kind === 'pc') {
            for (const line of op.config.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              const res = executePcCommand(staged, dev.id, trimmed);
              if (res.error) {
                throw new WorkspaceError('CONFIG_ERROR', `${dev.name} error on "${trimmed}": ${res.output}`);
              }
            }
          } else {
            const applied = applyRunningConfig(staged, dev.id, op.config);
            if (!applied.ok) {
              throw new WorkspaceError('CONFIG_ERROR', `${dev.name} config errors: ${applied.errors.join('; ')}`);
            }
          }
          break;
        }

        case 'reset_device': {
          const dev = staged.findDevice(op.device);
          if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${op.device}" not found`);
          staged.state.devices[dev.id] = createDevice(dev.kind, dev.id, dev.name, dev.x, dev.y);
          break;
        }
      }
    }

    staged.convergeRouting();
    this.sim = staged;
    this.dirty = true;
    this.revision++;
    const snap = this.getSnapshot();
    this.emit('topology_changed', actor, snap);
    return snap;
  }

  public inspectDevice(deviceRef: string) {
    const dev = this.sim.findDevice(deviceRef);
    if (!dev) {
      throw new WorkspaceError('NOT_FOUND', `Device "${deviceRef}" not found`);
    }

    const interfaces = Object.values(dev.interfaces).map((iface) => {
      const st = this.sim.getInterfaceLinkStatus(dev.id, iface.name);
      return {
        name: iface.name,
        mac: iface.mac,
        adminUp: iface.adminUp,
        status: st.status,
        lineProtocol: st.lineProtocol,
        description: iface.description,
        ipv4: iface.ipv4 ?? null,
        switchport: iface.switchport ?? null,
        ospf: iface.ospf,
        helperAddresses: iface.helperAddresses,
        dhcpClient: iface.dhcpClient ?? false,
        subinterfaces: Object.values(iface.subinterfaces).map((s) => ({
          ...s,
          ...this.sim.getInterfaceLinkStatus(dev.id, s.name),
        })),
      };
    });

    const svis = Object.values(dev.svis).map((svi) => ({
      ...svi,
      ...this.sim.getInterfaceLinkStatus(dev.id, svi.name),
    }));

    const runningConfig =
      dev.kind === 'pc'
        ? [
            `hostname ${dev.name}`,
            dev.interfaces['eth0']?.ipv4
              ? `ip ${dev.interfaces['eth0'].ipv4.address} ${dev.interfaces['eth0'].ipv4.mask}${dev.defaultGateway ? ` ${dev.defaultGateway}` : ''}`
              : '! no IP configured',
          ].join('\n')
        : generateRunningConfig(dev);

    return {
      revision: this.revision,
      id: dev.id,
      name: dev.name,
      kind: dev.kind,
      x: dev.x,
      y: dev.y,
      defaultGateway: dev.defaultGateway ?? null,
      runningConfig,
      interfaces,
      svis,
      vlans: Object.values(dev.vlans),
      macTable: dev.macTable,
      arpTable: dev.arpTable,
      routingTable: dev.kind === 'router' ? computeRib(this.sim, dev) : [],
      ospfNeighbors: dev.ospfNeighbors,
      ospfLsdb: Object.values(dev.ospfLsdb),
      dhcpLeases: dev.dhcpLeases,
      cliHistory: (this.cliHistory.get(dev.id) ?? []).slice(-50),
    };
  }

  private recordCliHistory(entry: Omit<CliHistoryEntry, 'seq' | 'timestamp'>): void {
    const list = this.cliHistory.get(entry.deviceId) ?? [];
    list.push({
      ...entry,
      seq: ++this.cliSeq,
      timestamp: new Date().toISOString(),
    });
    if (list.length > MAX_CLI_HISTORY_PER_DEVICE) {
      list.splice(0, list.length - MAX_CLI_HISTORY_PER_DEVICE);
    }
    this.cliHistory.set(entry.deviceId, list);
  }

  public getCliHistory(params: { device?: string; limit?: number } = {}): {
    revision: number;
    entries: CliHistoryEntry[];
  } {
    const limit = Math.max(1, Math.min(200, params.limit ?? 50));
    if (params.device) {
      const dev = this.sim.findDevice(params.device);
      if (!dev) {
        throw new WorkspaceError('NOT_FOUND', `Device "${params.device}" not found`);
      }
      const list = this.cliHistory.get(dev.id) ?? [];
      return { revision: this.revision, entries: list.slice(-limit) };
    }
    const merged: CliHistoryEntry[] = [];
    for (const list of this.cliHistory.values()) {
      merged.push(...list);
    }
    merged.sort((a, b) => a.seq - b.seq);
    return { revision: this.revision, entries: merged.slice(-limit) };
  }

  public execCli(params: {
    device: string;
    commands: string[];
    mode?: IosMode;
    read_only?: boolean;
    actor?: Actor;
    expected_revision?: number;
  }): {
    deviceId: string;
    prompt: string;
    results: Array<{ command: string; output: string; error?: boolean }>;
    mutated: boolean;
    revision: number;
  } {
    const dev = this.sim.findDevice(params.device);
    if (!dev) {
      throw new WorkspaceError('NOT_FOUND', `Device "${params.device}" not found`);
    }

    const readOnly = params.read_only === true;
    const actor = params.actor ?? 'agent';

    if (readOnly) {
      // Run on an isolated clone and enforce read-only command check
      const clone = this.sim.clone();
      const simDev = clone.state.devices[dev.id]!;
      const sess = createIosSession(dev.id, params.mode ?? 'priv');
      const results: Array<{ command: string; output: string; error?: boolean }> = [];

      for (const cmd of params.commands) {
        if (dev.kind === 'pc') {
          if (!isReadOnlyPcCommand(cmd)) {
            throw new WorkspaceError(
              'READ_ONLY_VIOLATION',
              `Command "${cmd}" is not permitted when read_only=true`,
            );
          }
          const r = executePcCommand(clone, dev.id, cmd);
          results.push({ command: cmd, output: r.output, error: r.error });
        } else {
          if (!isReadOnlyIosCommand(cmd, sess.mode)) {
            throw new WorkspaceError(
              'READ_ONLY_VIOLATION',
              `Command "${cmd}" is not permitted when read_only=true`,
            );
          }
          const r = executeIosCommand(clone, sess, cmd);
          results.push({ command: cmd, output: r.output, error: r.error });
        }
      }

      return {
        deviceId: dev.id,
        prompt: dev.kind === 'pc' ? getPcPrompt(simDev) : getIosPrompt(simDev, sess),
        results,
        mutated: false,
        revision: this.revision,
      };
    }

    this.checkExpectedRevision(params.expected_revision);
    const sess = createIosSession(dev.id, params.mode ?? 'priv');
    const results: Array<{ command: string; output: string; error?: boolean }> = [];
    let anyMutated = false;
    const allTraces: PacketTraceEvent[] = [];

    for (const cmd of params.commands) {
      const promptBefore = dev.kind === 'pc' ? getPcPrompt(dev) : getIosPrompt(dev, sess);
      const r =
        dev.kind === 'pc'
          ? executePcCommand(this.sim, dev.id, cmd)
          : executeIosCommand(this.sim, sess, cmd);
      const promptAfter = dev.kind === 'pc' ? getPcPrompt(dev) : getIosPrompt(dev, sess);
      this.recordCliHistory({
        deviceId: dev.id,
        deviceName: dev.name,
        actor,
        promptBefore,
        command: cmd,
        output: r.output,
        error: Boolean(r.error),
        mutated: r.mutated,
        promptAfter,
      });
      results.push({ command: cmd, output: r.output, error: r.error });
      if (r.mutated) anyMutated = true;
      if (r.trace && r.trace.length > 0) allTraces.push(...r.trace);
    }

    if (anyMutated) {
      this.dirty = true;
      this.revision++;
      this.emit('device_config_changed', actor, {
        deviceId: dev.id,
        device: this.inspectDevice(dev.id),
      });
    }
    if (allTraces.length > 0) {
      this.emit('packet_trace', actor, { deviceId: dev.id, trace: allTraces });
    }

    return {
      deviceId: dev.id,
      prompt: dev.kind === 'pc' ? getPcPrompt(dev) : getIosPrompt(dev, sess),
      results,
      mutated: anyMutated,
      revision: this.revision,
    };
  }

  /**
   * Interactive terminal helper for browser xterm.js sessions (maintains per-device IosSession).
   */
  public getOrCreateTerminalSession(deviceId: string): { prompt: string; device: Device } {
    const dev = this.sim.findDevice(deviceId);
    if (!dev) {
      throw new WorkspaceError('NOT_FOUND', `Device "${deviceId}" not found`);
    }
    if (dev.kind === 'pc') {
      return { prompt: getPcPrompt(dev), device: dev };
    }
    let sess = this.iosSessions.get(dev.id);
    if (!sess) {
      sess = createIosSession(dev.id, 'user');
      this.iosSessions.set(dev.id, sess);
    }
    return { prompt: getIosPrompt(dev, sess), device: dev };
  }

  public handleTerminalLine(
    deviceId: string,
    line: string,
  ): { output: string; prompt: string; mutated: boolean; trace?: PacketTraceEvent[] } {
    const dev = this.sim.findDevice(deviceId);
    if (!dev) {
      throw new WorkspaceError('NOT_FOUND', `Device "${deviceId}" not found`);
    }

    if (dev.kind === 'pc') {
      const promptBefore = getPcPrompt(dev);
      const res = executePcCommand(this.sim, dev.id, line);
      const promptAfter = getPcPrompt(dev);
      this.recordCliHistory({
        deviceId: dev.id,
        deviceName: dev.name,
        actor: 'human',
        promptBefore,
        command: line,
        output: res.output,
        error: Boolean(res.error),
        mutated: res.mutated,
        promptAfter,
      });
      if (res.mutated) {
        this.dirty = true;
        this.revision++;
        this.emit('device_config_changed', 'human', {
          deviceId: dev.id,
          device: this.inspectDevice(dev.id),
        });
      }
      if (res.trace && res.trace.length > 0) {
        this.emit('packet_trace', 'human', { deviceId: dev.id, trace: res.trace });
      }
      return {
        output: res.output,
        prompt: promptAfter,
        mutated: res.mutated,
        trace: res.trace,
      };
    }

    let sess = this.iosSessions.get(dev.id);
    if (!sess) {
      sess = createIosSession(dev.id, 'user');
      this.iosSessions.set(dev.id, sess);
    }
    const promptBefore = getIosPrompt(dev, sess);
    const res = executeIosCommand(this.sim, sess, line);
    const promptAfter = getIosPrompt(dev, sess);
    this.recordCliHistory({
      deviceId: dev.id,
      deviceName: dev.name,
      actor: 'human',
      promptBefore,
      command: line,
      output: res.output,
      error: Boolean(res.error),
      mutated: res.mutated,
      promptAfter,
    });
    if (res.mutated) {
      this.dirty = true;
      this.revision++;
      this.emit('device_config_changed', 'human', {
        deviceId: dev.id,
        device: this.inspectDevice(dev.id),
      });
    }
    if (res.trace && res.trace.length > 0) {
      this.emit('packet_trace', 'human', { deviceId: dev.id, trace: res.trace });
    }
    return {
      output: res.output,
      prompt: promptAfter,
      mutated: res.mutated,
      trace: res.trace,
    };
  }

  public handleTerminalComplete(
    deviceId: string,
    input: string,
  ): { completed: string; suggestions: string[] } {
    const dev = this.sim.findDevice(deviceId);
    if (!dev || dev.kind === 'pc') return { completed: input, suggestions: [] };
    let sess = this.iosSessions.get(dev.id);
    if (!sess) {
      sess = createIosSession(dev.id, 'user');
      this.iosSessions.set(dev.id, sess);
    }
    return completeIosInput(this.sim, sess, input);
  }

  public handleTerminalInterrupt(deviceId: string): { prompt: string } {
    const dev = this.sim.findDevice(deviceId);
    if (!dev) throw new WorkspaceError('NOT_FOUND', `Device "${deviceId}" not found`);
    if (dev.kind === 'pc') return { prompt: getPcPrompt(dev) };
    const sess = this.iosSessions.get(dev.id);
    if (sess && sess.mode !== 'user' && sess.mode !== 'priv') {
      sess.mode = 'priv';
      sess.currentInterface = undefined;
      sess.currentSubif = undefined;
      sess.currentVlan = undefined;
      sess.currentOspfPid = undefined;
      sess.currentDhcpPool = undefined;
    }
    return { prompt: getIosPrompt(dev, sess ?? createIosSession(dev.id, 'user')) };
  }

  /**
   * Run ping / traceroute / dhcp_renew probe.
   * Defaults to `live: false` (runs on an isolated snapshot clone tagged with `sourceRevision`).
   */
  public runProbe(params: {
    kind: 'ping' | 'traceroute' | 'dhcp_renew';
    fromDevice: string;
    targetIp?: string;
    live?: boolean;
    actor?: Actor;
  }): ProbeResult {
    const live = params.live === true;
    const actor = params.actor ?? 'agent';
    const sourceRevision = this.revision;

    if (!live) {
      const clone = this.sim.clone();
      return clone.runProbe(
        params.kind,
        params.fromDevice,
        params.targetIp,
        sourceRevision,
        true,
      );
    }

    const res = this.sim.runProbe(
      params.kind,
      params.fromDevice,
      params.targetIp,
      sourceRevision,
      false,
    );
    this.dirty = true;
    this.revision++;
    res.sourceRevision = sourceRevision;
    if (res.trace.length > 0) {
      this.emit('packet_trace', actor, { deviceId: params.fromDevice, trace: res.trace });
    }
    this.emit('topology_changed', actor, this.getSnapshot());
    return res;
  }

  public setLabTask(
    task: LabTask,
    opts: { expected_revision?: number; actor?: Actor } = {},
  ): WorkspaceSnapshot {
    this.checkExpectedRevision(opts.expected_revision);
    this.sim.state.labTask = structuredClone(task);
    if (task.title) {
      this.sim.state.name = task.title;
    }
    this.dirty = true;
    this.revision++;
    const snap = this.getSnapshot();
    this.emit('lab_updated', opts.actor ?? 'agent', snap);
    return snap;
  }

  /**
   * Grade current workspace against its LabTask.
   * Always clones `sim` internally; never mutates live ARP/MAC/DHCP or revision.
   */
  public gradeLab(actor: Actor = 'agent'): GradeResult {
    const task = this.sim.state.labTask;
    if (!task) {
      throw new WorkspaceError('NO_LAB_TASK', 'No labTask / grading rubric is defined on the active workspace');
    }
    const result = gradeTopology(this.sim, task, this.revision);
    this.lastGrade = result;
    this.emit('grade_result', actor, result);
    return result;
  }
}
