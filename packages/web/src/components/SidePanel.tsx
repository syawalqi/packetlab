import React, { useState } from 'react';
import type { GradeResult, LabTask } from '@packetlab/sim';
import type { DeviceInspectorDetail } from '../hooks/usePacketLab';

interface SidePanelProps {
  labTask?: LabTask;
  lastGrade?: GradeResult;
  revision: number;
  deviceDetail: DeviceInspectorDetail | null;
  onGradeLab: () => void;
  onOpenTerminal: (deviceId: string) => void;
}

export const SidePanel: React.FC<SidePanelProps> = ({
  labTask,
  lastGrade,
  revision,
  deviceDetail,
  onGradeLab,
  onOpenTerminal,
}) => {
  const [tab, setTab] = useState<'lab' | 'inspector'>('lab');
  const [showHints, setShowHints] = useState(false);

  const activeTab = deviceDetail && tab === 'inspector' ? 'inspector' : tab === 'lab' ? 'lab' : 'inspector';

  return (
    <aside
      style={{
        width: 370,
        flexShrink: 0,
        borderLeft: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* Panel Tabs */}
      <div
        style={{
          display: 'flex',
          borderBottom: '1px solid var(--border)',
          background: '#0f1624',
        }}
      >
        <button
          onClick={() => setTab('lab')}
          style={{
            flex: 1,
            padding: '10px 12px',
            border: 'none',
            borderBottom: activeTab === 'lab' ? '2px solid var(--accent)' : '2px solid transparent',
            background: 'transparent',
            color: activeTab === 'lab' ? '#f8fafc' : 'var(--text-muted)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Lab Brief & Grade
        </button>
        <button
          onClick={() => setTab('inspector')}
          style={{
            flex: 1,
            padding: '10px 12px',
            border: 'none',
            borderBottom: activeTab === 'inspector' ? '2px solid var(--accent)' : '2px solid transparent',
            background: 'transparent',
            color: activeTab === 'inspector' ? '#f8fafc' : 'var(--text-muted)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Device Inspector {deviceDetail ? `(${deviceDetail.name})` : ''}
        </button>
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 14, fontSize: 13 }}>
        {activeTab === 'lab' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {!labTask ? (
              <div style={{ color: 'var(--text-muted)', lineHeight: 1.5 }}>
                <p style={{ marginTop: 0 }}>
                  No lab scenario loaded yet. Pick a starter lab from the top bar, or ask Antigravity via MCP to set up a custom practice topology and rubric!
                </p>
                <p className="mono" style={{ fontSize: 11, color: '#64748b' }}>
                  Workspace rev {revision}
                </p>
              </div>
            ) : (
              <>
                <div>
                  <h3 style={{ margin: '0 0 6px 0', fontSize: 15, color: '#f8fafc' }}>
                    {labTask.title}
                  </h3>
                  <p style={{ margin: 0, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                    {labTask.description}
                  </p>
                </div>

                {labTask.objectives.length > 0 && (
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 6 }}>
                      Objectives
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {labTask.objectives.map((obj, idx) => (
                        <li key={idx} style={{ color: '#cbd5e1', lineHeight: 1.4 }}>
                          {obj}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {labTask.hints.length > 0 && (
                  <div>
                    <button
                      onClick={() => setShowHints((s) => !s)}
                      style={{
                        background: 'var(--bg-panel)',
                        border: '1px solid var(--border)',
                        color: 'var(--accent)',
                        borderRadius: 6,
                        padding: '5px 10px',
                        fontSize: 12,
                      }}
                    >
                      {showHints ? 'Hide Hints' : `Show Hints (${labTask.hints.length})`}
                    </button>
                    {showHints && (
                      <ul style={{ margin: '8px 0 0 0', paddingLeft: 18, color: '#fbbf24', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {labTask.hints.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <button
                  onClick={onGradeLab}
                  style={{
                    background: 'var(--accent-strong)',
                    border: 'none',
                    color: '#fff',
                    borderRadius: 8,
                    padding: '9px 14px',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  Check / Grade Lab
                </button>

                {lastGrade && (
                  <div
                    style={{
                      border: `1px solid ${lastGrade.passed ? 'var(--green)' : 'var(--border)'}`,
                      background: 'var(--bg-panel)',
                      borderRadius: 8,
                      padding: 10,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, color: lastGrade.passed ? 'var(--green)' : '#f8fafc' }}>
                        {lastGrade.passed ? 'PASSED' : 'IN PROGRESS'} — {lastGrade.percentage}%
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        rev {lastGrade.sourceRevision} · isolated
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {lastGrade.checks.map((c) => (
                        <div
                          key={c.id}
                          style={{
                            padding: 7,
                            borderRadius: 6,
                            background: '#0f1624',
                            borderLeft: `3px solid ${c.passed ? 'var(--green)' : 'var(--red)'}`,
                          }}
                        >
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#f1f5f9' }}>
                            {c.passed ? '✓' : '✗'} {c.description}
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                            {c.evidence}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'inspector' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {!deviceDetail ? (
              <div style={{ color: 'var(--text-muted)' }}>
                Click any Router, Switch, or PC on the canvas to inspect its L1/L2 link status, IP configuration, and tables. Double-click a device to open its CLI console.
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#f8fafc' }}>
                      {deviceDetail.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {deviceDetail.kind.toUpperCase()} · rev {deviceDetail.revision}
                    </div>
                  </div>
                  <button
                    onClick={() => onOpenTerminal(deviceDetail.id)}
                    style={{
                      background: '#1e293b',
                      border: '1px solid var(--accent)',
                      color: 'var(--accent)',
                      borderRadius: 6,
                      padding: '5px 10px',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    Open CLI
                  </button>
                </div>

                {/* Interfaces (L1/L2 status separated from L3 IP) */}
                <section>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 6 }}>
                    Interfaces (L1/L2 Link & L3 IP)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {deviceDetail.interfaces.map((iface) => (
                      <div
                        key={iface.name}
                        className="mono"
                        style={{
                          padding: '6px 8px',
                          background: 'var(--bg-panel)',
                          borderRadius: 6,
                          fontSize: 11,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#f1f5f9', fontWeight: 600 }}>{iface.name}</span>
                          <span style={{ color: iface.status === 'up' ? 'var(--green)' : 'var(--red)' }}>
                            {iface.status}/{iface.lineProtocol}
                          </span>
                        </div>
                        <div style={{ color: '#94a3b8', marginTop: 2 }}>
                          IP: {iface.ipv4 ? `${iface.ipv4.address} (${iface.ipv4.mask})` : 'unassigned'}
                          {iface.switchport &&
                            ` · L2: ${iface.switchport.mode}${
                              iface.switchport.mode === 'access'
                                ? ` vlan ${iface.switchport.accessVlan}`
                                : ` trunk [${
                                    iface.switchport.trunkAllowedVlans === 'all'
                                      ? 'all'
                                      : iface.switchport.trunkAllowedVlans.join(',')
                                  }]`
                            }`}
                        </div>
                        {iface.subinterfaces.map((sub) => (
                          <div
                            key={sub.name}
                            style={{
                              marginTop: 4,
                              paddingLeft: 8,
                              borderLeft: '2px solid #334155',
                              color: '#cbd5e1',
                            }}
                          >
                            <div>
                              {sub.name} ({sub.status}/{sub.lineProtocol}) dot1Q {sub.dot1qVlan ?? '?'}
                            </div>
                            <div style={{ color: '#94a3b8' }}>
                              IP: {sub.ipv4 ? `${sub.ipv4.address} (${sub.ipv4.mask})` : 'unassigned'}
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </section>

                {/* Switch VLANs & MAC table */}
                {deviceDetail.kind === 'switch' && (
                  <>
                    <section>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                        VLANs ({deviceDetail.vlans.length})
                      </div>
                      <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                        {deviceDetail.vlans.map((v) => (
                          <div key={v.id}>
                            VLAN {v.id} — {v.name}
                          </div>
                        ))}
                      </div>
                    </section>
                    <section>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                        MAC Table ({deviceDetail.macTable.length})
                      </div>
                      <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                        {deviceDetail.macTable.length === 0
                          ? 'Empty'
                          : deviceDetail.macTable.map((m, i) => (
                              <div key={i}>
                                V{m.vlan} {m.mac} → {m.port}
                              </div>
                            ))}
                      </div>
                    </section>
                  </>
                )}

                {/* Router RIB & OSPF Neighbors */}
                {deviceDetail.kind === 'router' && (
                  <>
                    <section>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                        Routing Table ({deviceDetail.routingTable.length})
                      </div>
                      <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                        {deviceDetail.routingTable.length === 0
                          ? 'No active routes'
                          : deviceDetail.routingTable.map((r, i) => (
                              <div key={i}>
                                {r.code} {r.destination}/{r.cidr}{' '}
                                {r.nextHop ? `via ${r.nextHop}` : `dev ${r.exitInterface}`}
                              </div>
                            ))}
                      </div>
                    </section>
                    {deviceDetail.ospfNeighbors.length > 0 && (
                      <section>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                          OSPF Neighbors
                        </div>
                        <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                          {deviceDetail.ospfNeighbors.map((n, i) => (
                            <div key={i}>
                              {n.routerId} [{n.state}/{n.role}] @ {n.peerIp} ({n.interfaceName})
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                    {deviceDetail.dhcpLeases.length > 0 && (
                      <section>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                          DHCP Leases
                        </div>
                        <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                          {deviceDetail.dhcpLeases.map((l, i) => (
                            <div key={i}>
                              {l.ip} → {l.mac} ({l.poolName})
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}

                {/* ARP Table */}
                <section>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                    ARP Table ({deviceDetail.arpTable.length})
                  </div>
                  <div className="mono" style={{ fontSize: 11, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>
                    {deviceDetail.arpTable.length === 0
                      ? 'Empty'
                      : deviceDetail.arpTable.map((a, i) => (
                          <div key={i}>
                            {a.ip} → {a.mac} ({a.interfaceName})
                          </div>
                        ))}
                  </div>
                </section>

                {/* Running Config */}
                <section>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8', marginBottom: 4 }}>
                    Running Config
                  </div>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      fontSize: 11,
                      background: '#090d14',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 8,
                      overflowX: 'auto',
                      color: '#cbd5e1',
                    }}
                  >
                    {deviceDetail.runningConfig}
                  </pre>
                </section>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
