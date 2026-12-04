import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callDaemonUnix, startDaemon, type RunningDaemon } from '../src/server';

const tempDirs: string[] = [];
const daemons: RunningDaemon[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packetlab-daemon-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop()!;
    await d.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Daemon Unix Bridge, Concurrency, Persistence, and Snapshot Isolation', () => {
  test('supports lab lifecycle, edit_topology, read_only exec_cli, save/open, and CONFLICT on stale revision', async () => {
    const dir = makeTempDir();
    const sock = path.join(dir, 'daemon.sock');
    const daemon = await startDaemon({ port: 0, socketPath: sock });
    daemons.push(daemon);

    // Health endpoint returns 200
    const healthRes = await fetch(`${daemon.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean };
    expect(health.ok).toBe(true);

    const created = (await callDaemonUnix(sock, 'create_lab', { name: 'Bridge Lab' })) as {
      revision: number;
    };
    const rev1 = created.revision;

    const edited = (await callDaemonUnix(sock, 'edit_topology', {
      expected_revision: rev1,
      ops: [
        { op: 'add_device', id: 'r1', kind: 'router', name: 'R1', x: 100, y: 100 },
        { op: 'add_device', id: 'pc1', kind: 'pc', name: 'PC1', x: 250, y: 100 },
        { op: 'connect', fromDevice: 'r1', fromPort: 'GigabitEthernet0/0', toDevice: 'pc1', toPort: 'eth0' },
        {
          op: 'apply_config',
          device: 'r1',
          config: 'interface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown',
        },
      ],
    })) as { revision: number };
    expect(edited.revision).toBe(rev1 + 1);

    // Stale expected_revision must fail with CONFLICT without mutating
    await expect(
      callDaemonUnix(sock, 'edit_topology', {
        expected_revision: rev1,
        ops: [{ op: 'move_device', device: 'r1', x: 999, y: 999 }],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // read_only: true allows show commands and rejects config commands
    const roShow = (await callDaemonUnix(sock, 'exec_cli', {
      device: 'R1',
      commands: ['show ip interface brief'],
      read_only: true,
    })) as { results: Array<{ output: string }>; mutated: boolean };
    expect(roShow.mutated).toBe(false);
    expect(roShow.results[0].output).toContain('10.0.0.1');

    await expect(
      callDaemonUnix(sock, 'exec_cli', {
        device: 'R1',
        commands: ['configure terminal'],
        read_only: true,
      }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });

    // Save and reopen
    const savePath = path.join(dir, 'saved.pktlab.json');
    await callDaemonUnix(sock, 'save_lab', { path: savePath });
    expect(fs.existsSync(savePath)).toBe(true);

    await callDaemonUnix(sock, 'create_lab', { name: 'Blank' });
    const reopened = (await callDaemonUnix(sock, 'open_lab', { path: savePath })) as {
      topology: { devices: Record<string, unknown> };
    };
    expect(Object.keys(reopened.topology.devices)).toContain('r1');
  });

  test('End-to-end snapshot isolation: grade_lab and default run_probe preserve live ARP/MAC/DHCP/revision; live:true updates them', async () => {
    const dir = makeTempDir();
    const sock = path.join(dir, 'daemon.sock');
    const daemon = await startDaemon({ port: 0, socketPath: sock });
    daemons.push(daemon);

    await callDaemonUnix(sock, 'create_lab', { name: 'Isolation Test' });
    await callDaemonUnix(sock, 'edit_topology', {
      ops: [
        { op: 'add_device', id: 'r1', kind: 'router', name: 'R1', x: 100, y: 100 },
        { op: 'add_device', id: 'sw1', kind: 'switch', name: 'SW1', x: 250, y: 100 },
        { op: 'add_device', id: 'pc1', kind: 'pc', name: 'PC1', x: 400, y: 100 },
        { op: 'connect', fromDevice: 'r1', fromPort: 'GigabitEthernet0/0', toDevice: 'sw1', toPort: 'GigabitEthernet0/1' },
        { op: 'connect', fromDevice: 'sw1', fromPort: 'FastEthernet0/1', toDevice: 'pc1', toPort: 'eth0' },
        {
          op: 'apply_config',
          device: 'r1',
          config: [
            'ip dhcp excluded-address 192.168.50.1',
            'ip dhcp pool LAN',
            ' network 192.168.50.0 255.255.255.0',
            ' default-router 192.168.50.1',
            'interface GigabitEthernet0/0',
            ' ip address 192.168.50.1 255.255.255.0',
            ' no shutdown',
          ].join('\n'),
        },
        {
          op: 'apply_config',
          device: 'pc1',
          config: 'ip 192.168.50.99 255.255.255.0 192.168.50.1',
        },
      ],
    });

    await callDaemonUnix(sock, 'set_lab_task', {
      labTask: {
        title: 'Isolation Lab',
        description: 'Verify non-mutating grading and probing',
        objectives: ['Ping gateway'],
        hints: [],
        checks: [
          {
            id: 'ping-gw',
            description: 'PC1 can ping R1',
            type: 'ping_succeeds',
            fromDevice: 'PC1',
            targetIp: '192.168.50.1',
          },
        ],
      },
    });

    // Capture exact live state before grading or probing
    const topoBefore = (await callDaemonUnix(sock, 'inspect_topology')) as { revision: number };
    const r1Before = (await callDaemonUnix(sock, 'inspect_device', { device: 'R1' })) as {
      arpTable: unknown[];
      dhcpLeases: unknown[];
    };
    const sw1Before = (await callDaemonUnix(sock, 'inspect_device', { device: 'SW1' })) as {
      macTable: unknown[];
    };
    const pc1Before = (await callDaemonUnix(sock, 'inspect_device', { device: 'PC1' })) as {
      arpTable: unknown[];
      interfaces: Array<{ ipv4: { address: string } | null }>;
    };

    expect(r1Before.arpTable).toHaveLength(0);
    expect(sw1Before.macTable).toHaveLength(0);
    expect(pc1Before.arpTable).toHaveLength(0);
    expect(r1Before.dhcpLeases).toHaveLength(0);
    expect(pc1Before.interfaces[0].ipv4?.address).toBe('192.168.50.99');

    // 1. Run grade_lab (must clone and NOT mutate live ARP/MAC/revision)
    const grade = (await callDaemonUnix(sock, 'grade_lab')) as {
      passed: boolean;
      sourceRevision: number;
      isolated: boolean;
    };
    expect(grade.passed).toBe(true);
    expect(grade.isolated).toBe(true);
    expect(grade.sourceRevision).toBe(topoBefore.revision);

    // 2. Run default run_probe (live defaults to false) for ping AND dhcp_renew
    const probePing = (await callDaemonUnix(sock, 'run_probe', {
      kind: 'ping',
      fromDevice: 'PC1',
      targetIp: '192.168.50.1',
    })) as { success: boolean; sourceRevision: number; isolated: boolean };
    expect(probePing.success).toBe(true);
    expect(probePing.isolated).toBe(true);
    expect(probePing.sourceRevision).toBe(topoBefore.revision);

    const probeDhcp = (await callDaemonUnix(sock, 'run_probe', {
      kind: 'dhcp_renew',
      fromDevice: 'PC1',
    })) as { success: boolean; assignedIp?: string; sourceRevision: number; isolated: boolean };
    expect(probeDhcp.success).toBe(true);
    expect(probeDhcp.assignedIp).toBe('192.168.50.2');
    expect(probeDhcp.isolated).toBe(true);
    expect(probeDhcp.sourceRevision).toBe(topoBefore.revision);

    // Verify live workspace is STRICTLY UNCHANGED after grade_lab + isolated run_probe!
    const topoAfterIso = (await callDaemonUnix(sock, 'inspect_topology')) as { revision: number };
    const r1AfterIso = (await callDaemonUnix(sock, 'inspect_device', { device: 'R1' })) as {
      arpTable: unknown[];
      dhcpLeases: unknown[];
    };
    const sw1AfterIso = (await callDaemonUnix(sock, 'inspect_device', { device: 'SW1' })) as {
      macTable: unknown[];
    };
    const pc1AfterIso = (await callDaemonUnix(sock, 'inspect_device', { device: 'PC1' })) as {
      arpTable: unknown[];
      interfaces: Array<{ ipv4: { address: string } | null }>;
    };

    expect(topoAfterIso.revision).toBe(topoBefore.revision);
    expect(r1AfterIso.arpTable).toEqual(r1Before.arpTable);
    expect(r1AfterIso.dhcpLeases).toEqual(r1Before.dhcpLeases);
    expect(sw1AfterIso.macTable).toEqual(sw1Before.macTable);
    expect(pc1AfterIso.arpTable).toEqual(pc1Before.arpTable);
    expect(pc1AfterIso.interfaces[0].ipv4?.address).toBe('192.168.50.99');

    // 3. Now explicitly pass live: true -> MUST mutate live ARP, MAC, DHCP lease, and revision!
    const liveDhcp = (await callDaemonUnix(sock, 'run_probe', {
      kind: 'dhcp_renew',
      fromDevice: 'PC1',
      live: true,
    })) as { success: boolean; isolated: boolean; assignedIp?: string };
    expect(liveDhcp.success).toBe(true);
    expect(liveDhcp.isolated).toBe(false);
    expect(liveDhcp.assignedIp).toBe('192.168.50.2');

    const livePing = (await callDaemonUnix(sock, 'run_probe', {
      kind: 'ping',
      fromDevice: 'PC1',
      targetIp: '192.168.50.1',
      live: true,
    })) as { success: boolean; isolated: boolean };
    expect(livePing.success).toBe(true);
    expect(livePing.isolated).toBe(false);

    const topoAfterLive = (await callDaemonUnix(sock, 'inspect_topology')) as { revision: number };
    const r1AfterLive = (await callDaemonUnix(sock, 'inspect_device', { device: 'R1' })) as {
      arpTable: unknown[];
      dhcpLeases: Array<{ ip: string }>;
    };
    const sw1AfterLive = (await callDaemonUnix(sock, 'inspect_device', { device: 'SW1' })) as {
      macTable: unknown[];
    };
    const pc1AfterLive = (await callDaemonUnix(sock, 'inspect_device', { device: 'PC1' })) as {
      arpTable: unknown[];
      interfaces: Array<{ ipv4: { address: string } | null }>;
    };

    expect(topoAfterLive.revision).toBeGreaterThan(topoBefore.revision);
    expect(r1AfterLive.dhcpLeases[0]?.ip).toBe('192.168.50.2');
    expect(pc1AfterLive.interfaces[0].ipv4?.address).toBe('192.168.50.2');
    expect(r1AfterLive.arpTable.length).toBeGreaterThan(0);
    expect(sw1AfterLive.macTable.length).toBeGreaterThan(0);
    expect(pc1AfterLive.arpTable.length).toBeGreaterThan(0);
  });
});
