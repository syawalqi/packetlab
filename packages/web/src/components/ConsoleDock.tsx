import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { Device } from '@packetlab/sim';
import type { TermEventListener } from '../hooks/usePacketLab';

interface ConsoleDockProps {
  openTabs: string[];
  activeTabId: string | null;
  devices: Record<string, Device>;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  subscribeTerminal: (fn: TermEventListener) => () => void;
  sendTermLine: (deviceId: string, line: string) => number;
  requestTermComplete: (deviceId: string, input: string) => number;
  sendTermInterrupt: (deviceId: string) => number;
}

interface TermInstancePaneProps {
  device: Device;
  visible: boolean;
  subscribeTerminal: (fn: TermEventListener) => () => void;
  sendTermLine: (deviceId: string, line: string) => number;
  requestTermComplete: (deviceId: string, input: string) => number;
  sendTermInterrupt: (deviceId: string) => number;
}

const TermInstancePane: React.FC<TermInstancePaneProps> = ({
  device,
  visible,
  subscribeTerminal,
  sendTermLine,
  requestTermComplete,
  sendTermInterrupt,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lineBufRef = useRef('');
  const promptRef = useRef(`${device.name}>`);
  const historyRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace',
      fontSize: 13,
      theme: {
        background: '#090d14',
        foreground: '#e2e8f0',
        cursor: '#38bdf8',
      },
      convertEol: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    term.writeln(`\x1b[36mConnected to ${device.name} (${device.kind.toUpperCase()}) — type "?" or "help"\x1b[0m`);
    term.write(promptRef.current);

    const redrawLine = (nextBuf: string) => {
      term.write('\r\x1b[K' + promptRef.current + nextBuf);
      lineBufRef.current = nextBuf;
    };

    const unsub = subscribeTerminal((msg) => {
      if (msg.deviceId !== device.id) return;
      if (msg.type === 'term_ready' && msg.prompt) {
        promptRef.current = msg.prompt;
        redrawLine('');
        return;
      }
      if (msg.type === 'term_output') {
        if (msg.output) {
          term.writeln('');
          for (const outLine of msg.output.split('\n')) {
            term.writeln(outLine);
          }
        } else {
          term.writeln('');
        }
        if (msg.prompt) promptRef.current = msg.prompt;
        lineBufRef.current = '';
        term.write(promptRef.current);
        return;
      }
      if (msg.type === 'term_complete_result') {
        if (msg.completed && msg.completed !== lineBufRef.current) {
          redrawLine(msg.completed);
        } else if (msg.suggestions && msg.suggestions.length > 0) {
          term.writeln('');
          term.writeln(msg.suggestions.join('  '));
          term.write(promptRef.current + lineBufRef.current);
        }
      }
    });

    const keyDisp = term.onData((data) => {
      // Ctrl+C or Ctrl+Z -> exit config mode cleanly
      if (data === '\x03' || data === '\x1a') {
        lineBufRef.current = '';
        term.writeln('^C');
        sendTermInterrupt(device.id);
        return;
      }
      // Enter
      if (data === '\r') {
        const line = lineBufRef.current;
        if (line.trim()) {
          historyRef.current.push(line);
          histIdxRef.current = historyRef.current.length;
        }
        sendTermLine(device.id, line);
        return;
      }
      // Backspace
      if (data === '\x7f' || data === '\b') {
        if (lineBufRef.current.length > 0) {
          redrawLine(lineBufRef.current.slice(0, -1));
        }
        return;
      }
      // Tab completion
      if (data === '\t') {
        requestTermComplete(device.id, lineBufRef.current);
        return;
      }
      // Up arrow
      if (data === '\x1b[A') {
        if (historyRef.current.length > 0 && histIdxRef.current > 0) {
          histIdxRef.current--;
          redrawLine(historyRef.current[histIdxRef.current] ?? '');
        }
        return;
      }
      // Down arrow
      if (data === '\x1b[B') {
        if (histIdxRef.current < historyRef.current.length - 1) {
          histIdxRef.current++;
          redrawLine(historyRef.current[histIdxRef.current] ?? '');
        } else {
          histIdxRef.current = historyRef.current.length;
          redrawLine('');
        }
        return;
      }
      // Instant ? help (like Cisco IOS)
      if (data === '?' && lineBufRef.current.trim() === '') {
        term.write('?');
        sendTermLine(device.id, '?');
        return;
      }
      // Printable characters
      if (data >= ' ' && data !== '\x7f') {
        lineBufRef.current += data;
        term.write(data);
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
    ro.observe(el);

    return () => {
      unsub();
      keyDisp.dispose();
      ro.disconnect();
      term.dispose();
    };
  }, [device.id, device.kind, device.name, requestTermComplete, sendTermInterrupt, sendTermLine, subscribeTerminal]);

  useEffect(() => {
    if (visible) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
        } catch {
          // ignore
        }
      }, 20);
    }
  }, [visible]);

  return (
    <div
      ref={hostRef}
      style={{
        display: visible ? 'block' : 'none',
        width: '100%',
        height: '100%',
        padding: '4px 8px',
        background: '#090d14',
      }}
    />
  );
};

export const ConsoleDock: React.FC<ConsoleDockProps> = ({
  openTabs,
  activeTabId,
  devices,
  onSelectTab,
  onCloseTab,
  subscribeTerminal,
  sendTermLine,
  requestTermComplete,
  sendTermInterrupt,
}) => {
  const [height, setHeight] = useState(250);

  if (openTabs.length === 0) return null;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (ev: PointerEvent) => {
      setHeight(Math.max(140, Math.min(520, startH + (startY - ev.clientY))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      style={{
        height,
        borderTop: '1px solid var(--border)',
        background: '#090d14',
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
      }}
    >
      {/* Drag resize handle */}
      <div
        onPointerDown={startResize}
        style={{
          height: 5,
          cursor: 'ns-resize',
          background: '#151d2e',
        }}
      />
      {/* Tabs bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: '0 8px',
          height: 32,
          background: '#111827',
          borderBottom: '1px solid var(--border)',
          overflowX: 'auto',
        }}
      >
        {openTabs.map((id) => {
          const dev = devices[id];
          if (!dev) return null;
          const active = activeTabId === id;
          return (
            <div
              key={id}
              onClick={() => onSelectTab(id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 10px',
                borderRadius: '6px 6px 0 0',
                background: active ? '#090d14' : 'transparent',
                border: active ? '1px solid var(--border)' : '1px solid transparent',
                borderBottom: 'none',
                color: active ? '#38bdf8' : 'var(--text-muted)',
                fontSize: 12,
                fontWeight: active ? 600 : 400,
                cursor: 'pointer',
              }}
            >
              <span>{dev.name} CLI</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(id);
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  padding: 0,
                  fontSize: 13,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {/* Terminal Panes */}
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
        {openTabs.map((id) => {
          const dev = devices[id];
          if (!dev) return null;
          return (
            <TermInstancePane
              key={id}
              device={dev}
              visible={activeTabId === id}
              subscribeTerminal={subscribeTerminal}
              sendTermLine={sendTermLine}
              requestTermComplete={requestTermComplete}
              sendTermInterrupt={sendTermInterrupt}
            />
          );
        })}
      </div>
    </div>
  );
};
