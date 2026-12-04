import { spawn } from 'node:child_process';
import { MCP_TOOLS, ensureDaemonRunning, runMcpStdio } from './mcp';
import { resolveDefaultSocketPath } from './paths';
import { callDaemonUnix, startDaemon } from './server';

function parseFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function openBrowser(url: string): void {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    // ignore headless environments
  }
}

async function runServe(args: string[]): Promise<void> {
  const portStr = parseFlag(args, '--port');
  const port = portStr !== undefined ? Number(portStr) : 47321;
  const socketPath = parseFlag(args, '--socket') ?? resolveDefaultSocketPath();
  const noOpen = hasFlag(args, '--no-open');
  const template = parseFlag(args, '--template');

  const daemon = await startDaemon({ port, socketPath });
  if (template) {
    daemon.workspace.createLab({ template }, 'human');
  }

  console.log(`PacketLab running at ${daemon.url}`);
  console.log(`Unix bridge socket: ${daemon.socketPath}`);

  if (!noOpen) {
    openBrowser(daemon.url);
  }

  const shutdown = async () => {
    await daemon.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Keep process alive until signal
  await new Promise(() => {});
}

async function runBridge(args: string[]): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  const socketPath = parseFlag(rest, '--socket') ?? resolveDefaultSocketPath();

  if (!sub || sub === 'help' || sub === '--help') {
    console.log(
      [
        'Usage: packetlab bridge <command> [args]',
        '  tools                                     Print MCP tool catalog',
        '  list                                      List active & saved labs',
        '  state                                     Inspect live topology & revision',
        '  create [--name N | --template T]          Create or load template lab',
        '  open <path>                               Open .pktlab.json file',
        '  save [path]                               Save workspace to .pktlab.json',
        '  inspect <device>                          Inspect device config & tables',
        '  apply <json>                              Apply edit_topology JSON ops',
        '  exec <device> <cmd> [--read-only]         Execute CLI command on device',
        '  probe <ping|traceroute|dhcp_renew> <dev> [targetIp] [--live]',
        '  grade                                     Grade active lab (isolated)',
      ].join('\n'),
    );
    return;
  }

  if (sub === 'tools') {
    console.log(JSON.stringify(MCP_TOOLS, null, 2));
    return;
  }

  await ensureDaemonRunning(socketPath);

  let result: unknown;
  switch (sub) {
    case 'list':
      result = await callDaemonUnix(socketPath, 'list_labs');
      break;
    case 'state':
      result = await callDaemonUnix(socketPath, 'inspect_topology');
      break;
    case 'create':
      result = await callDaemonUnix(socketPath, 'create_lab', {
        name: parseFlag(rest, '--name'),
        template: parseFlag(rest, '--template'),
      });
      break;
    case 'open':
      result = await callDaemonUnix(socketPath, 'open_lab', { path: rest[0] });
      break;
    case 'save':
      result = await callDaemonUnix(socketPath, 'save_lab', { path: rest[0] });
      break;
    case 'inspect':
      result = await callDaemonUnix(socketPath, 'inspect_device', { device: rest[0] });
      break;
    case 'history':
      result = await callDaemonUnix(socketPath, 'get_cli_history', {
        device: rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined,
      });
      break;
    case 'apply': {
      const parsed = JSON.parse(rest[0] ?? '{}');
      const ops = Array.isArray(parsed) ? parsed : parsed.ops;
      result = await callDaemonUnix(socketPath, 'edit_topology', {
        ops,
        expected_revision: parsed.expected_revision,
      });
      break;
    }
    case 'exec': {
      const device = rest[0];
      const readOnly = hasFlag(rest, '--read-only');
      const cmds = rest.slice(1).filter((t) => t !== '--read-only' && t !== '--socket' && t !== socketPath);
      result = await callDaemonUnix(socketPath, 'exec_cli', {
        device,
        commands: cmds,
        read_only: readOnly,
      });
      break;
    }
    case 'probe': {
      const kind = rest[0];
      const fromDevice = rest[1];
      const live = hasFlag(rest, '--live');
      const targetIp = rest[2] && !rest[2].startsWith('--') ? rest[2] : undefined;
      result = await callDaemonUnix(socketPath, 'run_probe', {
        kind,
        fromDevice,
        targetIp,
        live,
      });
      break;
    }
    case 'grade':
      result = await callDaemonUnix(socketPath, 'grade_lab');
      break;
    default:
      console.error(`Unknown bridge command "${sub}". Try "packetlab bridge help".`);
      process.exit(1);
  }

  console.log(JSON.stringify(result, null, 2));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'serve' || cmd.startsWith('--')) {
    const serveArgs = cmd === 'serve' ? args.slice(1) : args;
    await runServe(serveArgs);
    return;
  }

  if (cmd === 'mcp') {
    const sock = parseFlag(args.slice(1), '--socket') ?? resolveDefaultSocketPath();
    await runMcpStdio(sock);
    return;
  }

  if (cmd === 'bridge') {
    await runBridge(args.slice(1));
    return;
  }

  console.error(`Unknown subcommand "${cmd}". Supported: serve, mcp, bridge`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
