import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Device, DeviceKind, Link } from '@packetlab/sim';
import type { AnimatedPacket, LinkStatusInfo } from '../hooks/usePacketLab';

export type CanvasTool = 'select' | 'cable' | 'delete';

interface TopologyCanvasProps {
  devices: Record<string, Device>;
  links: Link[];
  linkStates: Record<string, LinkStatusInfo>;
  selectedDeviceId: string | null;
  tool: CanvasTool;
  packetAnimations: AnimatedPacket[];
  onSelectDevice: (id: string | null) => void;
  onOpenTerminal: (id: string) => void;
  onMoveDevice: (id: string, x: number, y: number) => void;
  onRemoveDevice: (id: string) => void;
  onConnectPorts: (fromDev: string, fromPort: string, toDev: string, toPort: string) => void;
  onDisconnectLink: (linkId: string) => void;
  onAddDeviceAt: (kind: DeviceKind, x: number, y: number) => void;
  pendingAddKind: DeviceKind | null;
  onClearPendingAdd: () => void;
}

function shortPort(name: string): string {
  return name
    .replace('GigabitEthernet', 'Gi')
    .replace('FastEthernet', 'Fa');
}

function primaryIpBadge(dev: Device): string | null {
  for (const iface of Object.values(dev.interfaces)) {
    if (iface.ipv4) return iface.ipv4.address;
    for (const sub of Object.values(iface.subinterfaces)) {
      if (sub.ipv4) return `${sub.ipv4.address}*`;
    }
  }
  for (const svi of Object.values(dev.svis)) {
    if (svi.ipv4) return svi.ipv4.address;
  }
  return null;
}

const PROTOCOL_COLOR: Record<string, string> = {
  ICMP: '#38bdf8',
  ARP: '#f59e0b',
  DHCP: '#a78bfa',
  OSPF: '#34d399',
  ETH: '#94a3b8',
};

function DeviceIcon({ kind }: { kind: DeviceKind }) {
  if (kind === 'router') {
    return (
      <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
        <circle cx="18" cy="18" r="15" fill="#172554" stroke="#38bdf8" strokeWidth="2" />
        <path d="M18 7v7m0 8v7M7 18h7m8 0h7" stroke="#bae6fd" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M15.5 10.5L18 8l2.5 2.5M15.5 25.5L18 28l2.5-2.5M10.5 15.5L8 18l2.5 2.5M25.5 15.5L28 18l-2.5 2.5" stroke="#bae6fd" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'switch') {
    return (
      <svg width="40" height="32" viewBox="0 0 40 32" fill="none">
        <rect x="2" y="4" width="36" height="24" rx="5" fill="#132a24" stroke="#34d399" strokeWidth="2" />
        <path d="M9 12h22M26 9l5 3-5 3M31 20H9M14 17l-5 3 5 3" stroke="#a7f3d0" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="36" height="34" viewBox="0 0 36 34" fill="none">
      <rect x="5" y="4" width="26" height="19" rx="3" fill="#1e1b4b" stroke="#a78bfa" strokeWidth="2" />
      <rect x="9" y="8" width="18" height="11" rx="1" fill="#312e81" />
      <path d="M14 23v4h8v-4M10 27h16" stroke="#c4b5fd" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export const TopologyCanvas: React.FC<TopologyCanvasProps> = ({
  devices,
  links,
  linkStates,
  selectedDeviceId,
  tool,
  packetAnimations,
  onSelectDevice,
  onOpenTerminal,
  onMoveDevice,
  onRemoveDevice,
  onConnectPorts,
  onDisconnectLink,
  onAddDeviceAt,
  pendingAddKind,
  onClearPendingAdd,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState({ x: 40, y: 30 });
  const [zoom, setZoom] = useState(1);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragOffset = useRef({ dx: 0, dy: 0 });
  const panning = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);

  const [cableStart, setCableStart] = useState<{ deviceId: string; port?: string } | null>(null);
  const [portPicker, setPortPicker] = useState<{ deviceId: string; step: 'from' | 'to' } | null>(null);
  const [nowMs, setNowMs] = useState(() => performance.now());

  useEffect(() => {
    if (packetAnimations.length === 0) return;
    let raf = 0;
    const tick = () => {
      setNowMs(performance.now());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [packetAnimations.length]);

  useEffect(() => {
    if (tool !== 'cable') {
      setCableStart(null);
      setPortPicker(null);
    }
  }, [tool]);

  const occupiedPorts = useMemo(() => {
    const set = new Set<string>();
    for (const l of links) {
      set.add(`${l.aDeviceId}:${l.aPort}`);
      set.add(`${l.bDeviceId}:${l.bPort}`);
    }
    return set;
  }, [links]);

  const getDevicePos = (dev: Device) => {
    if (draggingId === dev.id && dragPos) return dragPos;
    return { x: dev.x, y: dev.y };
  };

  const toWorld = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-node-card]')) return;
    if ((e.target as HTMLElement).closest('[data-port-picker]')) return;

    if (pendingAddKind) {
      const world = toWorld(e.clientX, e.clientY);
      onAddDeviceAt(pendingAddKind, world.x, world.y);
      onClearPendingAdd();
      return;
    }

    onSelectDevice(null);
    setPortPicker(null);
    panning.current = {
      startX: e.clientX,
      startY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingId) {
      const world = toWorld(e.clientX, e.clientY);
      setDragPos({
        x: Math.round(world.x - dragOffset.current.dx),
        y: Math.round(world.y - dragOffset.current.dy),
      });
      return;
    }
    if (panning.current) {
      setPan({
        x: panning.current.panX + (e.clientX - panning.current.startX),
        y: panning.current.panY + (e.clientY - panning.current.startY),
      });
    }
  };

  const handlePointerUp = () => {
    if (draggingId && dragPos) {
      const dev = devices[draggingId];
      if (dev && (dev.x !== dragPos.x || dev.y !== dragPos.y)) {
        onMoveDevice(draggingId, dragPos.x, dragPos.y);
      }
    }
    setDraggingId(null);
    setDragPos(null);
    panning.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom((z) => Math.max(0.4, Math.min(2.2, Number((z * factor).toFixed(2)))));
  };

  const handleNodeClick = (dev: Device, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tool === 'delete') {
      onRemoveDevice(dev.id);
      return;
    }
    if (tool === 'cable') {
      if (!cableStart || !cableStart.port) {
        setCableStart({ deviceId: dev.id });
        setPortPicker({ deviceId: dev.id, step: 'from' });
      } else if (cableStart.deviceId !== dev.id) {
        setPortPicker({ deviceId: dev.id, step: 'to' });
      }
      return;
    }
    onSelectDevice(dev.id);
  };

  const handlePortPick = (devId: string, portName: string) => {
    if (portPicker?.step === 'from') {
      setCableStart({ deviceId: devId, port: portName });
      setPortPicker(null);
    } else if (portPicker?.step === 'to' && cableStart?.port) {
      onConnectPorts(cableStart.deviceId, cableStart.port, devId, portName);
      setCableStart(null);
      setPortPicker(null);
    }
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background:
          'radial-gradient(circle at 1px 1px, #1e293b 1px, transparent 0)',
        backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        cursor: pendingAddKind ? 'crosshair' : tool === 'cable' ? 'cell' : 'default',
        userSelect: 'none',
      }}
    >
      {/* Status Banner for active tool */}
      {(pendingAddKind || tool === 'cable' || tool === 'delete') && (
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 20,
            background: '#1e293b',
            border: '1px solid #38bdf8',
            borderRadius: 999,
            padding: '6px 14px',
            fontSize: 12,
            color: '#e2e8f0',
          }}
        >
          {pendingAddKind
            ? `Click anywhere on canvas to place ${pendingAddKind.toUpperCase()}`
            : tool === 'delete'
              ? 'Delete mode: click a device or cable to remove it'
              : cableStart?.port
                ? `Cable from ${devices[cableStart.deviceId]?.name}:${shortPort(cableStart.port)} -> Click target device`
                : 'Cable mode: click source device to pick a port'}
        </div>
      )}

      {/* Zoom Controls */}
      <div
        style={{
          position: 'absolute',
          bottom: 12,
          right: 12,
          zIndex: 15,
          display: 'flex',
          gap: 6,
          background: 'rgba(17, 24, 39, 0.9)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          padding: 4,
          fontSize: 12,
        }}
      >
        <button
          onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: 'var(--text)', padding: '2px 8px' }}
        >
          -
        </button>
        <span style={{ padding: '2px 4px', color: 'var(--text-muted)' }}>
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: 'var(--text)', padding: '2px 8px' }}
        >
          +
        </button>
        <button
          onClick={() => {
            setPan({ x: 40, y: 30 });
            setZoom(1);
          }}
          style={{ background: 'transparent', border: 'none', color: 'var(--accent)', padding: '2px 8px' }}
        >
          Reset
        </button>
      </div>

      {/* World transform container */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
      >
        {/* SVG Cables & Packet Flow */}
        <svg
          width="4000"
          height="4000"
          style={{
            position: 'absolute',
            left: -1000,
            top: -1000,
            overflow: 'visible',
            pointerEvents: tool === 'delete' ? 'auto' : 'none',
          }}
        >
          <g transform="translate(1000, 1000)">
            {links.map((link) => {
              const a = devices[link.aDeviceId];
              const b = devices[link.bDeviceId];
              if (!a || !b) return null;
              const posA = getDevicePos(a);
              const posB = getDevicePos(b);

              const stA = linkStates[`${link.aDeviceId}:${link.aPort}`]?.status ?? 'down';
              const stB = linkStates[`${link.bDeviceId}:${link.bPort}`]?.status ?? 'down';
              // Strictly L1/L2 link status: green when up/up, red when down/admin-down
              const isUp = stA === 'up' && stB === 'up';
              const strokeColor = isUp ? '#22c55e' : '#ef4444';

              // Endpoint LED positions (18% and 82% along cable)
              const ledAX = posA.x + (posB.x - posA.x) * 0.18;
              const ledAY = posA.y + (posB.y - posA.y) * 0.18;
              const ledBX = posA.x + (posB.x - posA.x) * 0.82;
              const ledBY = posA.y + (posB.y - posA.y) * 0.82;

              return (
                <g
                  key={link.id}
                  style={{ cursor: tool === 'delete' ? 'pointer' : 'default' }}
                  onClick={(e) => {
                    if (tool === 'delete') {
                      e.stopPropagation();
                      onDisconnectLink(link.id);
                    }
                  }}
                >
                  <line
                    x1={posA.x}
                    y1={posA.y}
                    x2={posB.x}
                    y2={posB.y}
                    stroke={isUp ? '#334155' : '#451a1a'}
                    strokeWidth={3}
                    strokeDasharray={isUp ? undefined : '6 4'}
                  />
                  {/* Port LEDs */}
                  <circle cx={ledAX} cy={ledAY} r={4.5} fill={stA === 'up' ? '#22c55e' : '#ef4444'} stroke="#0b0f17" strokeWidth={1.2} />
                  <circle cx={ledBX} cy={ledBY} r={4.5} fill={stB === 'up' ? '#22c55e' : '#ef4444'} stroke="#0b0f17" strokeWidth={1.2} />

                  {/* Port Labels */}
                  <text
                    x={ledAX}
                    y={ledAY - 8}
                    fill="#94a3b8"
                    fontSize={10}
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    {shortPort(link.aPort)}
                  </text>
                  <text
                    x={ledBX}
                    y={ledBY - 8}
                    fill="#94a3b8"
                    fontSize={10}
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    {shortPort(link.bPort)}
                  </text>
                  {tool === 'delete' && (
                    <line
                      x1={posA.x}
                      y1={posA.y}
                      x2={posB.x}
                      y2={posB.y}
                      stroke={strokeColor}
                      strokeOpacity={0.25}
                      strokeWidth={14}
                    />
                  )}
                </g>
              );
            })}

            {/* Live animated packets */}
            {packetAnimations.map((anim) => {
              const t = (nowMs - anim.startedAt) / anim.durationMs;
              if (t < 0 || t > 1) return null;
              const from = devices[anim.event.fromDeviceId];
              const to = devices[anim.event.toDeviceId];
              if (!from || !to) return null;
              const p1 = getDevicePos(from);
              const p2 = getDevicePos(to);
              const cx = p1.x + (p2.x - p1.x) * t;
              const cy = p1.y + (p2.y - p1.y) * t;
              const color = PROTOCOL_COLOR[anim.event.protocol] ?? '#38bdf8';

              return (
                <g key={anim.key}>
                  <circle cx={cx} cy={cy} r={7} fill={color} stroke="#0b0f17" strokeWidth={2} />
                  <text
                    x={cx}
                    y={cy - 11}
                    fill={color}
                    fontSize={10}
                    fontWeight="bold"
                    textAnchor="middle"
                    fontFamily="monospace"
                  >
                    {anim.event.protocol}
                    {anim.event.vlanId ? `·V${anim.event.vlanId}` : ''}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Device Nodes */}
        {Object.values(devices).map((dev) => {
          const pos = getDevicePos(dev);
          const selected = selectedDeviceId === dev.id;
          const isCableSource = cableStart?.deviceId === dev.id;
          const ipBadge = primaryIpBadge(dev);

          return (
            <div
              key={dev.id}
              data-node-card
              onPointerDown={(e) => {
                if (tool !== 'select') return;
                e.stopPropagation();
                const world = toWorld(e.clientX, e.clientY);
                dragOffset.current = { dx: world.x - dev.x, dy: world.y - dev.y };
                setDraggingId(dev.id);
                setDragPos({ x: dev.x, y: dev.y });
                onSelectDevice(dev.id);
              }}
              onClick={(e) => handleNodeClick(dev, e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenTerminal(dev.id);
              }}
              style={{
                position: 'absolute',
                left: pos.x,
                top: pos.y,
                transform: 'translate(-50%, -50%)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                padding: '8px 10px',
                borderRadius: 10,
                background: selected
                  ? 'rgba(56, 189, 248, 0.14)'
                  : isCableSource
                    ? 'rgba(34, 197, 94, 0.14)'
                    : 'rgba(17, 24, 39, 0.88)',
                border: `1.5px solid ${
                  isCableSource
                    ? '#22c55e'
                    : selected
                      ? '#38bdf8'
                      : '#243045'
                }`,
                boxShadow: selected ? '0 0 0 2px rgba(56, 189, 248, 0.25)' : '0 4px 12px rgba(0,0,0,0.35)',
                cursor: tool === 'select' ? 'grab' : 'pointer',
                minWidth: 76,
              }}
            >
              <DeviceIcon kind={dev.kind} />
              <div style={{ fontSize: 12, fontWeight: 600, color: '#f8fafc', lineHeight: 1.1 }}>
                {dev.name}
              </div>
              {ipBadge && (
                <div
                  className="mono"
                  style={{
                    fontSize: 10,
                    color: '#94a3b8',
                    background: '#0b0f17',
                    padding: '1px 5px',
                    borderRadius: 4,
                  }}
                >
                  {ipBadge}
                </div>
              )}
            </div>
          );
        })}

        {/* Port Picker Popover */}
        {portPicker && devices[portPicker.deviceId] && (
          <div
            data-port-picker
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: devices[portPicker.deviceId].x + 52,
              top: devices[portPicker.deviceId].y - 30,
              zIndex: 30,
              background: '#111827',
              border: '1px solid #38bdf8',
              borderRadius: 8,
              padding: 8,
              minWidth: 170,
              boxShadow: '0 10px 25px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 600, color: '#38bdf8', marginBottom: 6 }}>
              Select {portPicker.step === 'from' ? 'Source' : 'Target'} Port ({devices[portPicker.deviceId].name})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 210, overflowY: 'auto' }}>
              {Object.keys(devices[portPicker.deviceId].interfaces).map((portName) => {
                const busy = occupiedPorts.has(`${portPicker.deviceId}:${portName}`);
                return (
                  <button
                    key={portName}
                    disabled={busy}
                    onClick={() => handlePortPick(portPicker.deviceId, portName)}
                    className="mono"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '4px 8px',
                      fontSize: 11,
                      borderRadius: 5,
                      border: '1px solid var(--border)',
                      background: busy ? '#0f172a' : '#1e293b',
                      color: busy ? '#475569' : '#e2e8f0',
                      cursor: busy ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <span>{shortPort(portName)}</span>
                    <span style={{ fontSize: 10 }}>{busy ? 'in use' : 'free'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
