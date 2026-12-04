import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import { resolveDefaultSocketPath, resolveWebDistDir } from './paths';
import { handleRpcMessage, type RpcRequest, type RpcResponse } from './rpc';
import { WorkspaceError, WorkspaceManager, type TopologyEditOp } from './workspace';

export interface DaemonOptions {
  port?: number;
  host?: string;
  socketPath?: string;
  webDistDir?: string;
  workspace?: WorkspaceManager;
}

export interface RunningDaemon {
  port: number;
  url: string;
  socketPath: string;
  workspace: WorkspaceManager;
  stop: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStaticFile(webDistDir: string, reqPath: string): Response {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const candidate = path.resolve(webDistDir, `.${cleanPath}`);

  if (candidate.startsWith(path.resolve(webDistDir)) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    const ext = path.extname(candidate);
    return new Response(Bun.file(candidate), {
      headers: { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' },
    });
  }

  const indexFile = path.join(webDistDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    return new Response(Bun.file(indexFile), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  return new Response(
    `<!doctype html><html><body><h1>PacketLab Daemon Running</h1><p>Web UI not built yet. Run <code>bun run build</code>.</p></body></html>`,
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

export async function startDaemon(opts: DaemonOptions = {}): Promise<RunningDaemon> {
  const workspace = opts.workspace ?? new WorkspaceManager();
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 47321;
  const socketPath = opts.socketPath ?? resolveDefaultSocketPath();
  const webDistDir = opts.webDistDir ?? resolveWebDistDir();

  // Prepare Unix socket directory & clean stale socket if unresponsive
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  if (fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }

  const wsClients = new Set<ServerWebSocket<unknown>>();

  const unsub = workspace.subscribe((ev) => {
    const msg = JSON.stringify({ type: 'event', event: ev });
    for (const client of wsClients) {
      try {
        client.send(msg);
      } catch {
        wsClients.delete(client);
      }
    }
  });

  // Start HTTP + WebSocket server
  const httpServer = Bun.serve({
    hostname: host,
    port,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        if (server.upgrade(req)) {
          return;
        }
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      if (url.pathname === '/api/health') {
        return Response.json({ ok: true, revision: workspace.revision, sessionId: workspace.sessionId });
      }
      return serveStaticFile(webDistDir, url.pathname);
    },
    websocket: {
      open(ws) {
        wsClients.add(ws);
        ws.send(
          JSON.stringify({
            type: 'snapshot',
            snapshot: workspace.getSnapshot(),
            labs: workspace.listLabs(),
          }),
        );
      },
      close(ws) {
        wsClients.delete(ws);
      },
      message(ws, raw) {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
        } catch {
          ws.send(JSON.stringify({ type: 'error', code: 'BAD_JSON', message: 'Invalid JSON' }));
          return;
        }

        const reqId = msg.reqId;
        try {
          switch (msg.type) {
            case 'get_snapshot':
              ws.send(
                JSON.stringify({
                  type: 'snapshot',
                  reqId,
                  snapshot: workspace.getSnapshot(),
                  labs: workspace.listLabs(),
                }),
              );
              break;

            case 'edit_topology':
              workspace.editTopology((msg.ops ?? []) as TopologyEditOp[], {
                expected_revision:
                  typeof msg.expected_revision === 'number' ? msg.expected_revision : undefined,
                actor: 'human',
              });
              ws.send(JSON.stringify({ type: 'ack', reqId, revision: workspace.revision }));
              break;

            case 'create_lab':
              workspace.createLab(
                {
                  name: typeof msg.name === 'string' ? msg.name : undefined,
                  template: typeof msg.template === 'string' ? msg.template : undefined,
                },
                'human',
              );
              ws.send(JSON.stringify({ type: 'ack', reqId, revision: workspace.revision }));
              break;

            case 'open_lab':
              workspace.openLab(String(msg.path ?? ''), 'human');
              ws.send(JSON.stringify({ type: 'ack', reqId, revision: workspace.revision }));
              break;

            case 'save_lab': {
              const saved = workspace.saveLab(typeof msg.path === 'string' ? msg.path : undefined);
              ws.send(JSON.stringify({ type: 'saved', reqId, ...saved }));
              break;
            }

            case 'inspect_device': {
              const detail = workspace.inspectDevice(String(msg.device ?? ''));
              ws.send(JSON.stringify({ type: 'device_detail', reqId, detail }));
              break;
            }

            case 'grade_lab': {
              const grade = workspace.gradeLab('human');
              ws.send(JSON.stringify({ type: 'grade_result', reqId, grade }));
              break;
            }

            case 'term_open': {
              const deviceId = String(msg.deviceId ?? '');
              const info = workspace.getOrCreateTerminalSession(deviceId);
              ws.send(
                JSON.stringify({
                  type: 'term_ready',
                  reqId,
                  deviceId: info.device.id,
                  prompt: info.prompt,
                }),
              );
              break;
            }

            case 'term_line': {
              const deviceId = String(msg.deviceId ?? '');
              const line = String(msg.line ?? '');
              const res = workspace.handleTerminalLine(deviceId, line);
              ws.send(
                JSON.stringify({
                  type: 'term_output',
                  reqId,
                  deviceId,
                  output: res.output,
                  prompt: res.prompt,
                }),
              );
              break;
            }

            case 'term_complete': {
              const deviceId = String(msg.deviceId ?? '');
              const input = String(msg.input ?? '');
              const res = workspace.handleTerminalComplete(deviceId, input);
              ws.send(
                JSON.stringify({
                  type: 'term_complete_result',
                  reqId,
                  deviceId,
                  ...res,
                }),
              );
              break;
            }

            case 'term_interrupt': {
              const deviceId = String(msg.deviceId ?? '');
              const res = workspace.handleTerminalInterrupt(deviceId);
              ws.send(
                JSON.stringify({
                  type: 'term_ready',
                  reqId,
                  deviceId,
                  prompt: res.prompt,
                }),
              );
              break;
            }

            default:
              ws.send(
                JSON.stringify({
                  type: 'error',
                  reqId,
                  code: 'UNKNOWN_TYPE',
                  message: `Unknown WS message type "${String(msg.type)}"`,
                }),
              );
          }
        } catch (err) {
          if (err instanceof WorkspaceError) {
            ws.send(
              JSON.stringify({
                type: 'error',
                reqId,
                code: err.code,
                message: err.message,
                details: err.details,
              }),
            );
          } else {
            ws.send(
              JSON.stringify({
                type: 'error',
                reqId,
                code: 'INTERNAL_ERROR',
                message: err instanceof Error ? err.message : String(err),
              }),
            );
          }
        }
      },
    },
  });

  // Start Unix domain socket JSON-RPC server (0600 permissions)
  const unixClients = new Set<net.Socket>();
  const unixSocketServer = net.createServer((conn) => {
    unixClients.add(conn);
    let buffer = '';
    let unsubConn: (() => void) | null = null;

    const cleanup = () => {
      unixClients.delete(conn);
      if (unsubConn) {
        unsubConn();
        unsubConn = null;
      }
    };

    conn.setEncoding('utf8');
    conn.on('close', cleanup);
    conn.on('error', cleanup);
    conn.on('data', (chunk: string) => {
      buffer += chunk;
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        let resp: RpcResponse;
        try {
          const req = JSON.parse(line) as RpcRequest;
          if (req.method === 'subscribe') {
            if (!unsubConn) {
              unsubConn = workspace.subscribe((ev) => {
                if (!conn.destroyed) {
                  conn.write(`${JSON.stringify({ event: ev })}\n`);
                }
              });
            }
            resp = {
              id: req.id ?? null,
              result: {
                snapshot: workspace.getSnapshot(),
                labs: workspace.listLabs(),
              },
            };
          } else {
            resp = handleRpcMessage(workspace, req);
          }
        } catch {
          resp = {
            id: null,
            error: { code: 'PARSE_ERROR', message: 'Invalid JSON request' },
          };
        }
        if (!conn.destroyed) {
          conn.write(`${JSON.stringify(resp)}\n`);
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    unixSocketServer.once('error', reject);
    unixSocketServer.listen(socketPath, () => {
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // ignore chmod failure on unsupported FS
      }
      resolve();
    });
  });

  const actualPort = httpServer.port ?? port;
  const url = `http://${host}:${actualPort}`;

  const stop = async () => {
    unsub();
    for (const c of wsClients) {
      try {
        c.close();
      } catch {
        // ignore
      }
    }
    wsClients.clear();
    httpServer.stop(true);
    for (const c of unixClients) {
      try {
        c.destroy();
      } catch {
        // ignore
      }
    }
    unixClients.clear();
    await new Promise<void>((resolve) => {
      unixSocketServer.close(() => resolve());
    });
    if (fs.existsSync(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // ignore
      }
    }
  };

  return {
    port: actualPort,
    url,
    socketPath,
    workspace,
    stop,
  };
}

/**
 * Send a single JSON-RPC call to a running PacketLab daemon over its Unix socket.
 */
export function callDaemonUnix(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 5000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ path: socketPath });
    let buffer = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        client.destroy();
        reject(new Error(`Daemon Unix RPC timeout (${timeoutMs}ms) for method ${method}`));
      }
    }, timeoutMs);

    client.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    client.on('connect', () => {
      const req: RpcRequest = { id: 1, method, params };
      client.write(`${JSON.stringify(req)}\n`);
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        settled = true;
        clearTimeout(timer);
        client.end();
        try {
          const resp = JSON.parse(line) as RpcResponse;
          if (resp.error) {
            const err = new WorkspaceError(
              resp.error.code,
              resp.error.message,
              resp.error.details,
            );
            reject(err);
          } else {
            resolve(resp.result);
          }
        } catch (err) {
          reject(err);
        }
      }
    });
  });
}
