import os from 'node:os';
import path from 'node:path';

export function resolveRepoRoot(): string {
  // packages/daemon/src/paths.ts -> repo root is 3 levels up
  return path.resolve(import.meta.dir, '../../..');
}

export function resolveDefaultSocketPath(): string {
  if (process.env.PACKETLAB_SOCKET) {
    return process.env.PACKETLAB_SOCKET;
  }
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (runtimeDir) {
    return path.join(runtimeDir, 'packetlab', 'daemon.sock');
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().uid;
  return path.join('/tmp', `packetlab-${uid}`, 'daemon.sock');
}

export function resolveLabsDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.PACKETLAB_LABS_DIR) {
    dirs.push(process.env.PACKETLAB_LABS_DIR);
  }
  dirs.push(path.join(resolveRepoRoot(), 'labs'));
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  dirs.push(path.join(dataHome, 'packetlab', 'labs'));
  return Array.from(new Set(dirs));
}

export function resolveWebDistDir(): string {
  if (process.env.PACKETLAB_WEB_DIST) {
    return process.env.PACKETLAB_WEB_DIST;
  }
  return path.join(resolveRepoRoot(), 'packages', 'web', 'dist');
}
