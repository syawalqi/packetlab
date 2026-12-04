import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDefaultSocketPath } from './paths';
import { callDaemonUnix } from './server';
import { WorkspaceError } from './workspace';

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'list_labs',
    description: 'List active PacketLab workspace session and saved .pktlab.json starter/practice labs.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_lab',
    description: 'Create a fresh empty lab or load a named starter template (e.g. "01-vlans-and-trunking").',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Title for a new empty lab' },
        template: { type: 'string', description: 'Starter template name or .pktlab.json path' },
        labTask: { type: 'object', description: 'Optional initial LabTask with title, description, objectives, hints, checks' },
      },
    },
  },
  {
    name: 'open_lab',
    description: 'Open an existing .pktlab.json lab file into the live workspace.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Path to .pktlab.json file' },
      },
    },
  },
  {
    name: 'save_lab',
    description: 'Save the current workspace to a .pktlab.json file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination path (defaults to current filePath if already saved)' },
      },
    },
  },
  {
    name: 'inspect_topology',
    description: 'Read live devices, ports (with L1/L2 link status separated from L3 IP), cables, lab task, and current revision.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'edit_topology',
    description: 'Atomically add/remove/move/rename devices, connect/disconnect cables, apply starter or fault configs, or reset devices.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        expected_revision: { type: 'number', description: 'Optional optimistic concurrency revision pin' },
        ops: {
          type: 'array',
          items: { type: 'object' },
          description: 'Array of topology operations (add_device, remove_device, move_device, rename_device, connect, disconnect, apply_config, reset_device)',
        },
      },
    },
  },
  {
    name: 'inspect_device',
    description: 'Read live running-config, interfaces (L1/L2 status & L3 IP), VLANs, MAC table, ARP table, RIB, OSPF neighbors, DHCP leases, and recent CLI history.',
    inputSchema: {
      type: 'object',
      required: ['device'],
      properties: {
        device: { type: 'string', description: 'Device ID or hostname (e.g. "R1", "SW1", "PC1")' },
      },
    },
  },
  {
    name: 'get_cli_history',
    description: 'Read recent CLI commands, prompts, outputs, and errors typed on one device or across all devices.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Optional device ID or hostname; omit for chronological history across all devices' },
        limit: { type: 'number', description: 'Max entries to return (default 50, max 200)' },
      },
    },
  },
  {
    name: 'exec_cli',
    description: 'Execute Cisco IOS or PC shell commands on a device. Set read_only=true to safely inspect without mutating state.',
    inputSchema: {
      type: 'object',
      required: ['device', 'commands'],
      properties: {
        device: { type: 'string' },
        commands: { type: 'array', items: { type: 'string' } },
        mode: {
          type: 'string',
          enum: ['user', 'priv', 'config', 'config-if', 'config-subif', 'config-vlan', 'config-router', 'dhcp-config'],
        },
        read_only: { type: 'boolean', description: 'If true, runs on a clone and rejects mutating commands' },
        expected_revision: { type: 'number' },
      },
    },
  },
  {
    name: 'run_probe',
    description: 'Run ping, traceroute, or dhcp_renew and return success plus hop-by-hop packet trace. Defaults to live=false (isolated clone tagged with sourceRevision); pass live=true to mutate live state.',
    inputSchema: {
      type: 'object',
      required: ['kind', 'fromDevice'],
      properties: {
        kind: { type: 'string', enum: ['ping', 'traceroute', 'dhcp_renew'] },
        fromDevice: { type: 'string' },
        targetIp: { type: 'string', description: 'Required for ping and traceroute' },
        live: { type: 'boolean', description: 'Default false (isolated). Set true to execute on the live workspace' },
      },
    },
  },
  {
    name: 'set_lab_task',
    description: 'Set or update the active lab brief, objectives, hints, and automated grading rubric checks.',
    inputSchema: {
      type: 'object',
      required: ['labTask'],
      properties: {
        expected_revision: { type: 'number' },
        labTask: {
          type: 'object',
          required: ['title', 'description', 'objectives', 'hints', 'checks'],
          properties: {
            title: { type: 'string' },
            description: { type: 'string' },
            objectives: { type: 'array', items: { type: 'string' } },
            hints: { type: 'array', items: { type: 'string' } },
            checks: { type: 'array', items: { type: 'object' } },
          },
        },
      },
    },
  },
  {
    name: 'grade_lab',
    description: 'Clone the workspace at current sourceRevision, evaluate all rubric checks and probes against the clone (zero mutation to live state), and return per-check results and score.',
    inputSchema: { type: 'object', properties: {} },
  },
];

export async function ensureDaemonRunning(socketPath: string): Promise<void> {
  try {
    await callDaemonUnix(socketPath, 'ping', {}, 800);
    return;
  } catch {
    // Not running; spawn detached daemon process
  }

  const cliPath = path.join(import.meta.dir, 'cli.ts');
  const bunExec = process.execPath;
  const child = spawn(bunExec, [cliPath, 'serve', '--no-open', '--socket', socketPath], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env },
  });
  child.unref();

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) {
      try {
        await callDaemonUnix(socketPath, 'ping', {}, 800);
        return;
      } catch {
        // retry shortly
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for PacketLab daemon at ${socketPath}`);
}

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export async function runMcpStdio(socketPath = resolveDefaultSocketPath()): Promise<void> {
  const writeMsg = (obj: unknown) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const handleRequest = async (req: JsonRpcReq) => {
    const id = req.id;

    // Notifications (no id) require no response
    if (id === undefined || id === null) {
      return;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          const clientVer =
            typeof req.params?.protocolVersion === 'string'
              ? req.params.protocolVersion
              : '2024-11-05';
          writeMsg({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: clientVer,
              capabilities: { tools: {} },
              serverInfo: { name: 'packetlab', version: '0.1.0' },
            },
          });
          break;
        }

        case 'ping':
          writeMsg({ jsonrpc: '2.0', id, result: {} });
          break;

        case 'tools/list':
          writeMsg({
            jsonrpc: '2.0',
            id,
            result: { tools: MCP_TOOLS },
          });
          break;

        case 'tools/call': {
          const toolName = String(req.params?.name ?? '');
          const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
          const known = MCP_TOOLS.some((t) => t.name === toolName);
          if (!known) {
            writeMsg({
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: `Unknown tool "${toolName}"` },
            });
            return;
          }

          await ensureDaemonRunning(socketPath);
          try {
            const result = await callDaemonUnix(socketPath, toolName, {
              ...args,
              actor: 'agent',
            });
            writeMsg({
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                structuredContent: result,
              },
            });
          } catch (err) {
            const code = err instanceof WorkspaceError ? err.code : 'TOOL_ERROR';
            const message = err instanceof Error ? err.message : String(err);
            writeMsg({
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{ type: 'text', text: JSON.stringify({ error: code, message }) }],
              },
            });
          }
          break;
        }

        default:
          writeMsg({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          });
      }
    } catch (err) {
      writeMsg({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  };

  let buffer = '';
  process.stdin.setEncoding('utf8');

  await new Promise<void>((resolve) => {
    process.stdin.on('data', async (chunk: string) => {
      buffer += chunk;
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        try {
          const req = JSON.parse(line) as JsonRpcReq;
          await handleRequest(req);
        } catch {
          // Ignore malformed line
        }
      }
    });

    process.stdin.on('end', () => resolve());
    process.stdin.on('close', () => resolve());
  });
}
