import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DeviceKind,
  GradeResult,
  PacketTraceEvent,
  RibEntry,
  TopologyState,
} from '@packetlab/sim';

export interface LinkStatusInfo {
  status: 'up' | 'down' | 'admin-down';
  lineProtocol: 'up' | 'down';
}

export interface WorkspaceSnapshotView {
  sessionId: string;
  revision: number;
  filePath?: string;
  dirty: boolean;
  lastGrade?: GradeResult;
  topology: TopologyState;
  linkStates: Record<string, LinkStatusInfo>;
}

export interface SavedLabMeta {
  name: string;
  path: string;
  title?: string;
}

export interface LabsCatalogView {
  active: {
    sessionId: string;
    name: string;
    revision: number;
    filePath?: string;
    deviceCount: number;
    linkCount: number;
  };
  savedLabs: SavedLabMeta[];
}

export interface DeviceInspectorDetail {
  revision: number;
  id: string;
  name: string;
  kind: DeviceKind;
  x: number;
  y: number;
  defaultGateway: string | null;
  runningConfig: string;
  interfaces: Array<{
    name: string;
    mac: string;
    adminUp: boolean;
    status: 'up' | 'down' | 'admin-down';
    lineProtocol: 'up' | 'down';
    description?: string;
    ipv4: { address: string; mask: string } | null;
    switchport: {
      mode: 'access' | 'trunk';
      accessVlan: number;
      trunkAllowedVlans: number[] | 'all';
      nativeVlan: number;
    } | null;
    ospf: { networkType: 'point-to-point' | 'broadcast'; priority: number; cost: number };
    helperAddresses: string[];
    dhcpClient: boolean;
    subinterfaces: Array<{
      id: number;
      name: string;
      adminUp: boolean;
      status: 'up' | 'down' | 'admin-down';
      lineProtocol: 'up' | 'down';
      dot1qVlan?: number;
      ipv4?: { address: string; mask: string };
      helperAddresses: string[];
    }>;
  }>;
  svis: Array<{
    vlanId: number;
    name: string;
    adminUp: boolean;
    status: 'up' | 'down' | 'admin-down';
    lineProtocol: 'up' | 'down';
    ipv4?: { address: string; mask: string };
  }>;
  vlans: Array<{ id: number; name: string }>;
  macTable: Array<{ mac: string; vlan: number; port: string; type: string }>;
  arpTable: Array<{ ip: string; mac: string; interfaceName: string; type: string }>;
  routingTable: RibEntry[];
  ospfNeighbors: Array<{
    routerId: string;
    interfaceName: string;
    peerIp: string;
    state: string;
    role: string;
    priority: number;
  }>;
  dhcpLeases: Array<{ ip: string; mask: string; mac: string; poolName: string }>;
}

export interface AnimatedPacket {
  key: string;
  event: PacketTraceEvent;
  startedAt: number;
  durationMs: number;
}

export interface ToastNotice {
  id: string;
  text: string;
  kind: 'info' | 'success' | 'error';
}

export type TermEventListener = (msg: {
  type: 'term_ready' | 'term_output' | 'term_complete_result';
  deviceId: string;
  prompt?: string;
  output?: string;
  completed?: string;
  suggestions?: string[];
  reqId?: number;
}) => void;

export function usePacketLab() {
  const wsRef = useRef<WebSocket | null>(null);
  const reqCounter = useRef(1);
  const termListeners = useRef(new Set<TermEventListener>());

  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshotView | null>(null);
  const [labs, setLabs] = useState<LabsCatalogView | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [deviceDetail, setDeviceDetail] = useState<DeviceInspectorDetail | null>(null);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [packetAnimations, setPacketAnimations] = useState<AnimatedPacket[]>([]);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const pushToast = useCallback((text: string, kind: ToastNotice['kind'] = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const sendWs = useCallback((payload: Record<string, unknown>): number => {
    const reqId = reqCounter.current++;
    const sock = wsRef.current;
    if (sock && sock.readyState === WebSocket.OPEN) {
      sock.send(JSON.stringify({ ...payload, reqId }));
    }
    return reqId;
  }, []);

  const enqueueTraceAnimation = useCallback((trace: PacketTraceEvent[]) => {
    const now = performance.now();
    const stepMs = 340;
    const items: AnimatedPacket[] = trace
      .filter((ev) => !ev.dropped)
      .slice(0, 24)
      .map((ev, idx) => ({
        key: `${now}-${ev.seq}-${idx}`,
        event: ev,
        startedAt: now + idx * stepMs,
        durationMs: stepMs,
      }));
    if (items.length === 0) return;

    setPacketAnimations((prev) => [...prev, ...items]);
    const totalMs = items.length * stepMs + 500;
    setTimeout(() => {
      const keys = new Set(items.map((i) => i.key));
      setPacketAnimations((prev) => prev.filter((p) => !keys.has(p.key)));
    }, totalMs);
  }, []);

  const inspectDevice = useCallback(
    (deviceId: string | null) => {
      setSelectedDeviceId(deviceId);
      if (!deviceId) {
        setDeviceDetail(null);
        return;
      }
      sendWs({ type: 'inspect_device', device: deviceId });
    },
    [sendWs],
  );

  // Refresh selected device inspector whenever revision advances
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedDeviceId;

  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (closed) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ type: 'get_snapshot', reqId: reqCounter.current++ }));
      };

      ws.onclose = () => {
        setConnected(false);
        wsRef.current = null;
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1200);
        }
      };

      ws.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }

        if (msg.type === 'snapshot') {
          const snap = msg.snapshot as WorkspaceSnapshotView;
          setSnapshot(snap);
          if (msg.labs) setLabs(msg.labs as LabsCatalogView);
          if (selectedRef.current && snap.topology.devices[selectedRef.current]) {
            ws.send(
              JSON.stringify({
                type: 'inspect_device',
                device: selectedRef.current,
                reqId: reqCounter.current++,
              }),
            );
          } else if (selectedRef.current) {
            setSelectedDeviceId(null);
            setDeviceDetail(null);
          }
          return;
        }

        if (msg.type === 'device_detail') {
          setDeviceDetail(msg.detail as DeviceInspectorDetail);
          return;
        }

        if (msg.type === 'grade_result') {
          const grade = msg.grade as GradeResult;
          setSnapshot((prev) => (prev ? { ...prev, lastGrade: grade } : prev));
          return;
        }

        if (
          msg.type === 'term_ready' ||
          msg.type === 'term_output' ||
          msg.type === 'term_complete_result'
        ) {
          for (const listener of termListeners.current) {
            listener(msg as Parameters<TermEventListener>[0]);
          }
          return;
        }

        if (msg.type === 'error') {
          pushToast(String(msg.message ?? 'Workspace error'), 'error');
          return;
        }

        if (msg.type === 'event') {
          const evObj = msg.event as {
            type: string;
            actor: 'human' | 'agent';
            payload: unknown;
          };

          if (evObj.type === 'topology_changed' || evObj.type === 'lab_updated') {
            const snap = evObj.payload as WorkspaceSnapshotView;
            setSnapshot(snap);
            if (evObj.actor === 'agent') {
              pushToast(
                evObj.type === 'lab_updated'
                  ? 'Agent updated lab scenario & rubric'
                  : 'Agent updated topology',
                'info',
              );
            }
            if (selectedRef.current && snap.topology.devices[selectedRef.current]) {
              ws.send(
                JSON.stringify({
                  type: 'inspect_device',
                  device: selectedRef.current,
                  reqId: reqCounter.current++,
                }),
              );
            }
          } else if (evObj.type === 'device_config_changed') {
            const data = evObj.payload as { deviceId: string; device: DeviceInspectorDetail };
            if (selectedRef.current === data.deviceId) {
              setDeviceDetail(data.device);
            }
            ws.send(JSON.stringify({ type: 'get_snapshot', reqId: reqCounter.current++ }));
          } else if (evObj.type === 'packet_trace') {
            const data = evObj.payload as { trace: PacketTraceEvent[] };
            enqueueTraceAnimation(data.trace);
          } else if (evObj.type === 'grade_result') {
            const grade = evObj.payload as GradeResult;
            setSnapshot((prev) => (prev ? { ...prev, lastGrade: grade } : prev));
            if (evObj.actor === 'agent') {
              pushToast(
                `Agent graded lab: ${grade.percentage}% (${grade.passed ? 'PASSED' : 'NEEDS WORK'})`,
                grade.passed ? 'success' : 'info',
              );
            }
          }
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [enqueueTraceAnimation, pushToast]);

  const subscribeTerminal = useCallback((fn: TermEventListener) => {
    termListeners.current.add(fn);
    return () => {
      termListeners.current.delete(fn);
    };
  }, []);

  const openTerminal = useCallback(
    (deviceId: string) => {
      setOpenTabs((prev) => (prev.includes(deviceId) ? prev : [...prev, deviceId]));
      setActiveTabId(deviceId);
      sendWs({ type: 'term_open', deviceId });
    },
    [sendWs],
  );

  const closeTerminal = useCallback((deviceId: string) => {
    setOpenTabs((prev) => {
      const next = prev.filter((id) => id !== deviceId);
      setActiveTabId((cur) => (cur === deviceId ? (next[next.length - 1] ?? null) : cur));
      return next;
    });
  }, []);

  const addDevice = useCallback(
    (kind: DeviceKind, x: number, y: number) => {
      const existing = Object.values(snapshot?.topology.devices ?? {});
      const prefix = kind === 'router' ? 'R' : kind === 'switch' ? 'SW' : 'PC';
      let num = 1;
      while (
        existing.some(
          (d) =>
            d.name.toLowerCase() === `${prefix}${num}`.toLowerCase() ||
            d.id.toLowerCase() === `${prefix.toLowerCase()}${num}`,
        )
      ) {
        num++;
      }
      const name = `${prefix}${num}`;
      const id = name.toLowerCase();
      sendWs({
        type: 'edit_topology',
        ops: [{ op: 'add_device', id, kind, name, x: Math.round(x), y: Math.round(y) }],
      });
    },
    [sendWs, snapshot],
  );

  const moveDevice = useCallback(
    (deviceId: string, x: number, y: number) => {
      sendWs({
        type: 'edit_topology',
        ops: [{ op: 'move_device', device: deviceId, x: Math.round(x), y: Math.round(y) }],
      });
    },
    [sendWs],
  );

  const removeDevice = useCallback(
    (deviceId: string) => {
      sendWs({ type: 'edit_topology', ops: [{ op: 'remove_device', device: deviceId }] });
      closeTerminal(deviceId);
    },
    [sendWs, closeTerminal],
  );

  const connectPorts = useCallback(
    (fromDevice: string, fromPort: string, toDevice: string, toPort: string) => {
      sendWs({
        type: 'edit_topology',
        ops: [{ op: 'connect', fromDevice, fromPort, toDevice, toPort }],
      });
    },
    [sendWs],
  );

  const disconnectLink = useCallback(
    (linkId: string) => {
      sendWs({ type: 'edit_topology', ops: [{ op: 'disconnect', linkId }] });
    },
    [sendWs],
  );

  const loadTemplate = useCallback(
    (template: string) => {
      setOpenTabs([]);
      setActiveTabId(null);
      setSelectedDeviceId(null);
      setDeviceDetail(null);
      sendWs({ type: 'create_lab', template });
    },
    [sendWs],
  );

  const createBlankLab = useCallback(() => {
    setOpenTabs([]);
    setActiveTabId(null);
    setSelectedDeviceId(null);
    setDeviceDetail(null);
    sendWs({ type: 'create_lab', name: 'New Practice Lab' });
  }, [sendWs]);

  const gradeLab = useCallback(() => {
    sendWs({ type: 'grade_lab' });
  }, [sendWs]);

  const sendTermLine = useCallback(
    (deviceId: string, line: string) => {
      return sendWs({ type: 'term_line', deviceId, line });
    },
    [sendWs],
  );

  const requestTermComplete = useCallback(
    (deviceId: string, input: string) => {
      return sendWs({ type: 'term_complete', deviceId, input });
    },
    [sendWs],
  );

  const sendTermInterrupt = useCallback(
    (deviceId: string) => {
      return sendWs({ type: 'term_interrupt', deviceId });
    },
    [sendWs],
  );

  return {
    connected,
    snapshot,
    labs,
    selectedDeviceId,
    deviceDetail,
    openTabs,
    activeTabId,
    setActiveTabId,
    packetAnimations,
    toasts,
    inspectDevice,
    openTerminal,
    closeTerminal,
    subscribeTerminal,
    sendTermLine,
    requestTermComplete,
    sendTermInterrupt,
    addDevice,
    moveDevice,
    removeDevice,
    connectPorts,
    disconnectLink,
    loadTemplate,
    createBlankLab,
    gradeLab,
  };
}
