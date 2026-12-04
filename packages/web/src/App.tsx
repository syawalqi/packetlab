import React, { useState } from 'react';
import type { DeviceKind } from '@packetlab/sim';
import { ConsoleDock } from './components/ConsoleDock';
import { SidePanel } from './components/SidePanel';
import { TopologyCanvas, type CanvasTool } from './components/TopologyCanvas';
import { usePacketLab } from './hooks/usePacketLab';

function ToolButton({
  active,
  onClick,
  children,
  danger,
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '5px 10px',
        borderRadius: 6,
        fontSize: 12,
        fontWeight: 600,
        border: `1px solid ${active ? (danger ? '#ef4444' : '#38bdf8') : 'var(--border)'}`,
        background: active ? (danger ? 'rgba(239,68,68,0.18)' : 'rgba(56,189,248,0.16)') : '#151d2e',
        color: active ? '#f8fafc' : '#cbd5e1',
      }}
    >
      {children}
    </button>
  );
}

export default function App() {
  const {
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
  } = usePacketLab();

  const [tool, setTool] = useState<CanvasTool>('select');
  const [pendingAddKind, setPendingAddKind] = useState<DeviceKind | null>(null);

  const devices = snapshot?.topology.devices ?? {};
  const links = snapshot?.topology.links ?? [];
  const linkStates = snapshot?.linkStates ?? {};
  const savedLabs = labs?.savedLabs ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}>
      {/* Top Toolbar */}
      <header
        style={{
          height: 48,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          background: '#0f1624',
          borderBottom: '1px solid var(--border)',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15, letterSpacing: '-0.02em', color: '#38bdf8' }}>
            PacketLab
          </span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              color: connected ? '#4ade80' : '#f87171',
              background: '#151d2e',
              padding: '2px 8px',
              borderRadius: 999,
              border: '1px solid var(--border)',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: connected ? '#22c55e' : '#ef4444',
              }}
            />
            {connected ? `Live · rev ${snapshot?.revision ?? 0}` : 'Reconnecting...'}
          </span>

          <select
            value=""
            onChange={(e) => {
              if (e.target.value === '__new__') {
                createBlankLab();
              } else if (e.target.value) {
                loadTemplate(e.target.value);
              }
            }}
            style={{
              background: '#151d2e',
              color: '#e2e8f0',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: '5px 8px',
              fontSize: 12,
            }}
          >
            <option value="" disabled>
              Labs: {snapshot?.topology.name ?? 'Loading...'}
            </option>
            <option value="__new__">+ New Blank Lab</option>
            {savedLabs.map((lab) => (
              <option key={lab.path} value={lab.name}>
                {lab.title ?? lab.name}
              </option>
            ))}
          </select>
        </div>

        {/* Canvas Tools & Add Devices */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <ToolButton
            active={tool === 'select' && !pendingAddKind}
            onClick={() => {
              setTool('select');
              setPendingAddKind(null);
            }}
          >
            Select
          </ToolButton>
          <ToolButton
            active={tool === 'cable'}
            onClick={() => {
              setTool('cable');
              setPendingAddKind(null);
            }}
          >
            Cable
          </ToolButton>
          <ToolButton
            active={tool === 'delete'}
            danger
            onClick={() => {
              setTool('delete');
              setPendingAddKind(null);
            }}
          >
            Delete
          </ToolButton>

          <div style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 4px' }} />

          <ToolButton
            active={pendingAddKind === 'router'}
            onClick={() => {
              setTool('select');
              setPendingAddKind((k) => (k === 'router' ? null : 'router'));
            }}
          >
            + Router
          </ToolButton>
          <ToolButton
            active={pendingAddKind === 'switch'}
            onClick={() => {
              setTool('select');
              setPendingAddKind((k) => (k === 'switch' ? null : 'switch'));
            }}
          >
            + Switch
          </ToolButton>
          <ToolButton
            active={pendingAddKind === 'pc'}
            onClick={() => {
              setTool('select');
              setPendingAddKind((k) => (k === 'pc' ? null : 'pc'));
            }}
          >
            + PC
          </ToolButton>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
            <TopologyCanvas
              devices={devices}
              links={links}
              linkStates={linkStates}
              selectedDeviceId={selectedDeviceId}
              tool={tool}
              packetAnimations={packetAnimations}
              onSelectDevice={inspectDevice}
              onOpenTerminal={openTerminal}
              onMoveDevice={moveDevice}
              onRemoveDevice={removeDevice}
              onConnectPorts={connectPorts}
              onDisconnectLink={disconnectLink}
              onAddDeviceAt={addDevice}
              pendingAddKind={pendingAddKind}
              onClearPendingAdd={() => setPendingAddKind(null)}
            />

            {/* Toast Notifications */}
            {toasts.length > 0 && (
              <div
                style={{
                  position: 'absolute',
                  top: 12,
                  right: 12,
                  zIndex: 40,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {toasts.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      fontSize: 12,
                      background: '#111827',
                      border: `1px solid ${
                        t.kind === 'error'
                          ? '#ef4444'
                          : t.kind === 'success'
                            ? '#22c55e'
                            : '#38bdf8'
                      }`,
                      color: '#f8fafc',
                      boxShadow: '0 6px 18px rgba(0,0,0,0.4)',
                    }}
                  >
                    {t.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          <ConsoleDock
            openTabs={openTabs}
            activeTabId={activeTabId}
            devices={devices}
            onSelectTab={setActiveTabId}
            onCloseTab={closeTerminal}
            subscribeTerminal={subscribeTerminal}
            sendTermLine={sendTermLine}
            requestTermComplete={requestTermComplete}
            sendTermInterrupt={sendTermInterrupt}
          />
        </div>

        <SidePanel
          labTask={snapshot?.topology.labTask}
          lastGrade={snapshot?.lastGrade}
          revision={snapshot?.revision ?? 0}
          deviceDetail={deviceDetail}
          onGradeLab={gradeLab}
          onOpenTerminal={openTerminal}
        />
      </div>
    </div>
  );
}
