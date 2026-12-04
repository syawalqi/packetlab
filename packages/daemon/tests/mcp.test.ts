import { afterEach, describe, expect, test } from 'bun:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDaemon, type RunningDaemon } from '../src/server';

const tempDirs: string[] = [];
const daemons: RunningDaemon[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  while (children.length > 0) {
    const c = children.pop()!;
    c.kill('SIGTERM');
  }
  while (daemons.length > 0) {
    const d = daemons.pop()!;
    await d.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Stdio MCP Server Handshake and Tool Execution', () => {
  test('performs initialize, tools/list, and tools/call over stdio JSON-RPC', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packetlab-mcp-test-'));
    tempDirs.push(dir);
    const sock = path.join(dir, 'daemon.sock');

    const daemon = await startDaemon({ port: 0, socketPath: sock });
    daemons.push(daemon);

    const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
    const child = spawn(process.execPath, [cliPath, 'mcp', '--socket', sock], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.push(child);

    let buffer = '';
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
          const resolve = pending.get(parsed.id)!;
          pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    });

    const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP timeout waiting for ${method}`));
        }, 5000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' });
    expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe('packetlab');

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const list = await rpc(2, 'tools/list');
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((t) => t.name);
    expect(names).toEqual([
      'list_labs',
      'create_lab',
      'open_lab',
      'save_lab',
      'inspect_topology',
      'edit_topology',
      'inspect_device',
      'get_cli_history',
      'exec_cli',
      'run_probe',
      'set_lab_task',
      'grade_lab',
    ]);

    await rpc(3, 'tools/call', { name: 'create_lab', arguments: { name: 'MCP Practice' } });
    await rpc(4, 'tools/call', {
      name: 'edit_topology',
      arguments: {
        ops: [
          { op: 'add_device', id: 'pc1', kind: 'pc', name: 'PC1', x: 100, y: 100 },
          { op: 'add_device', id: 'pc2', kind: 'pc', name: 'PC2', x: 300, y: 100 },
          { op: 'connect', fromDevice: 'pc1', fromPort: 'eth0', toDevice: 'pc2', toPort: 'eth0' },
          { op: 'apply_config', device: 'PC1', config: 'ip 10.1.1.1 255.255.255.0' },
          { op: 'apply_config', device: 'PC2', config: 'ip 10.1.1.2 255.255.255.0' },
        ],
      },
    });
    await rpc(5, 'tools/call', {
      name: 'set_lab_task',
      arguments: {
        labTask: {
          title: 'MCP Ping Check',
          description: 'Direct link ping',
          objectives: ['Ping PC2'],
          hints: [],
          checks: [
            { id: 'p1', description: 'PC1 pings PC2', type: 'ping_succeeds', fromDevice: 'PC1', targetIp: '10.1.1.2' },
          ],
        },
      },
    });

    const probeCall = await rpc(6, 'tools/call', {
      name: 'run_probe',
      arguments: { kind: 'ping', fromDevice: 'PC1', targetIp: '10.1.1.2' },
    });
    const probeRes = (probeCall.result as { structuredContent: { success: boolean; isolated: boolean } }).structuredContent;
    expect(probeRes.success).toBe(true);
    expect(probeRes.isolated).toBe(true);

    const gradeCall = await rpc(7, 'tools/call', { name: 'grade_lab', arguments: {} });
    const gradeRes = (gradeCall.result as { structuredContent: { passed: boolean; percentage: number } }).structuredContent;
    expect(gradeRes.passed).toBe(true);
    expect(gradeRes.percentage).toBe(100);

    // Exercise remaining MCP tools: list_labs, inspect_topology, inspect_device, exec_cli, save_lab, open_lab, and error handling
    const listLabsCall = await rpc(8, 'tools/call', { name: 'list_labs', arguments: {} });
    const labsRes = (listLabsCall.result as { structuredContent: { savedLabs: unknown[] } }).structuredContent;
    expect(labsRes.savedLabs.length).toBeGreaterThanOrEqual(4);

    const inspTopo = await rpc(9, 'tools/call', { name: 'inspect_topology', arguments: {} });
    expect((inspTopo.result as { structuredContent: { devices: unknown[] } }).structuredContent.devices).toHaveLength(2);

    const inspDev = await rpc(10, 'tools/call', { name: 'inspect_device', arguments: { device: 'PC1' } });
    expect((inspDev.result as { structuredContent: { name: string } }).structuredContent.name).toBe('PC1');

    const roExec = await rpc(11, 'tools/call', {
      name: 'exec_cli',
      arguments: { device: 'PC1', commands: ['ipconfig'], read_only: true },
    });
    expect((roExec.result as { structuredContent: { results: Array<{ output: string }> } }).structuredContent.results[0].output).toContain('10.1.1.1');

    // Mutating command under read_only: true returns tool error
    const roReject = await rpc(12, 'tools/call', {
      name: 'exec_cli',
      arguments: { device: 'PC1', commands: ['ip 1.2.3.4 255.255.255.0'], read_only: true },
    });
    expect((roReject.result as { isError?: boolean }).isError).toBe(true);

    const savePath = path.join(dir, 'mcp-saved.pktlab.json');
    await rpc(13, 'tools/call', { name: 'save_lab', arguments: { path: savePath } });
    expect(fs.existsSync(savePath)).toBe(true);

    await rpc(14, 'tools/call', { name: 'create_lab', arguments: { template: '01-vlans-and-trunking' } });
    const afterTemplate = await rpc(15, 'tools/call', { name: 'inspect_topology', arguments: {} });
    expect((afterTemplate.result as { structuredContent: { devices: unknown[] } }).structuredContent.devices).toHaveLength(6);

    await rpc(16, 'tools/call', { name: 'open_lab', arguments: { path: savePath } });
    const afterReopen = await rpc(17, 'tools/call', { name: 'inspect_topology', arguments: {} });
    expect((afterReopen.result as { structuredContent: { devices: unknown[] } }).structuredContent.devices).toHaveLength(2);

    const histCall = await rpc(18, 'tools/call', { name: 'get_cli_history', arguments: { device: 'PC1' } });
    expect(Array.isArray((histCall.result as { structuredContent: { entries: unknown[] } }).structuredContent.entries)).toBe(true);
  });
});
