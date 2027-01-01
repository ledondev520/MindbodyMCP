import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const SDK_STDIO_CLOSE_WAITS_FOR_EXIT_MS = 2_000;

function signalUnlessAlreadyGone(pid: number): boolean {
  try {
    return process.kill(pid, 'SIGTERM');
  } catch {
    return false;
  }
}

export async function shutdownConnection(closingClient: Pick<Client, 'close'>, closingTransport: StdioClientTransport): Promise<void> {
  const pid = closingTransport.pid;
  if (pid) {
    signalUnlessAlreadyGone(pid);
  }
  await closingClient.close();
}
