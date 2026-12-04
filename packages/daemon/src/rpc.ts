import type { LabTask } from '@packetlab/sim';
import {
  WorkspaceError,
  WorkspaceManager,
  type Actor,
  type TopologyEditOp,
} from './workspace';

export interface RpcRequest {
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface RpcResponse {
  id: string | number | null;
  result?: unknown;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export function dispatchRpc(
  ws: WorkspaceManager,
  method: string,
  params: Record<string, unknown> = {},
): unknown {
  const actor = (params.actor as Actor | undefined) ?? 'agent';
  const expectedRevision =
    typeof params.expected_revision === 'number' ? params.expected_revision : undefined;

  switch (method) {
    case 'ping':
      return { ok: true, revision: ws.revision, sessionId: ws.sessionId };

    case 'get_snapshot':
      return {
        snapshot: ws.getSnapshot(),
        labs: ws.listLabs(),
      };

    case 'term_open': {
      const deviceId = String(params.deviceId ?? params.device ?? '');
      if (!deviceId) throw new WorkspaceError('INVALID_PARAMS', 'deviceId is required');
      const info = ws.getOrCreateTerminalSession(deviceId);
      return { deviceId: info.device.id, prompt: info.prompt };
    }

    case 'term_line': {
      const deviceId = String(params.deviceId ?? params.device ?? '');
      const line = String(params.line ?? '');
      if (!deviceId) throw new WorkspaceError('INVALID_PARAMS', 'deviceId is required');
      const res = ws.handleTerminalLine(deviceId, line);
      return { deviceId, ...res };
    }

    case 'term_complete': {
      const deviceId = String(params.deviceId ?? params.device ?? '');
      const input = String(params.input ?? '');
      if (!deviceId) throw new WorkspaceError('INVALID_PARAMS', 'deviceId is required');
      const res = ws.handleTerminalComplete(deviceId, input);
      return { deviceId, ...res };
    }

    case 'term_interrupt': {
      const deviceId = String(params.deviceId ?? params.device ?? '');
      if (!deviceId) throw new WorkspaceError('INVALID_PARAMS', 'deviceId is required');
      const res = ws.handleTerminalInterrupt(deviceId);
      return { deviceId, ...res };
    }

    case 'list_labs':
      return ws.listLabs();

    case 'create_lab':
      return ws.createLab(
        {
          name: typeof params.name === 'string' ? params.name : undefined,
          template: typeof params.template === 'string' ? params.template : undefined,
          labTask: params.labTask as LabTask | undefined,
        },
        actor,
      );

    case 'open_lab': {
      const p = params.path;
      if (typeof p !== 'string' || !p) {
        throw new WorkspaceError('INVALID_PARAMS', 'path is required');
      }
      return ws.openLab(p, actor);
    }

    case 'save_lab':
      return ws.saveLab(typeof params.path === 'string' ? params.path : undefined);

    case 'inspect_topology':
      return ws.inspectTopology();

    case 'edit_topology': {
      const ops = params.ops;
      if (!Array.isArray(ops)) {
        throw new WorkspaceError('INVALID_PARAMS', 'ops array is required');
      }
      return ws.editTopology(ops as TopologyEditOp[], {
        expected_revision: expectedRevision,
        actor,
      });
    }

    case 'inspect_device': {
      const dev = params.device;
      if (typeof dev !== 'string' || !dev) {
        throw new WorkspaceError('INVALID_PARAMS', 'device is required');
      }
      return ws.inspectDevice(dev);
    }

    case 'get_cli_history':
      return ws.getCliHistory({
        device: typeof params.device === 'string' && params.device ? params.device : undefined,
        limit: typeof params.limit === 'number' ? params.limit : undefined,
      });

    case 'exec_cli': {
      const dev = params.device;
      const cmds = params.commands;
      if (typeof dev !== 'string' || !Array.isArray(cmds)) {
        throw new WorkspaceError('INVALID_PARAMS', 'device and commands[] are required');
      }
      return ws.execCli({
        device: dev,
        commands: cmds.map(String),
        mode: typeof params.mode === 'string' ? (params.mode as never) : undefined,
        read_only: params.read_only === true,
        actor,
        expected_revision: expectedRevision,
      });
    }

    case 'run_probe': {
      const kind = params.kind;
      const fromDevice = params.fromDevice;
      if (
        (kind !== 'ping' && kind !== 'traceroute' && kind !== 'dhcp_renew') ||
        typeof fromDevice !== 'string'
      ) {
        throw new WorkspaceError(
          'INVALID_PARAMS',
          'kind ("ping"|"traceroute"|"dhcp_renew") and fromDevice are required',
        );
      }
      return ws.runProbe({
        kind,
        fromDevice,
        targetIp: typeof params.targetIp === 'string' ? params.targetIp : undefined,
        live: params.live === true,
        actor,
      });
    }

    case 'set_lab_task': {
      const task = (params.labTask ?? params.task ?? params) as LabTask;
      if (!task || typeof task.title !== 'string' || !Array.isArray(task.checks)) {
        throw new WorkspaceError('INVALID_PARAMS', 'Valid labTask with title and checks[] is required');
      }
      return ws.setLabTask(task, { expected_revision: expectedRevision, actor });
    }

    case 'grade_lab':
      return ws.gradeLab(actor);

    default:
      throw new WorkspaceError('METHOD_NOT_FOUND', `Unknown RPC method "${method}"`);
  }
}

export function handleRpcMessage(ws: WorkspaceManager, req: RpcRequest): RpcResponse {
  const id = req.id ?? null;
  try {
    const result = dispatchRpc(ws, req.method, req.params ?? {});
    return { id, result };
  } catch (err) {
    if (err instanceof WorkspaceError) {
      return {
        id,
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      };
    }
    return {
      id,
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}
