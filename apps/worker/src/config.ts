import { z } from '@workspace/zod'

/** The worker's environment, parsed once at startup. */
export const workerConfig = z.object({
  /**
   * The database's WebSocket endpoint, such as `ws://127.0.0.1:8000/rpc`. The worker holds one
   * connection to the directory; its endings are transactions, which the SDK runs only over
   * WebSocket.
   */
  SURREAL_URL: z.url({
    protocol: /^wss?$/,
    error: 'must be a ws:// or wss:// address: the worker holds one WebSocket to the directory',
  }),
  /**
   * The worker's own user of the `directory` database alone, with a role that reads and writes its
   * data: not the gateway's user and not root.
   */
  WORKER_SURREAL_USER: z.string().min(1),
  WORKER_SURREAL_PASS: z.string().min(1),
  LOG_LEVEL: z.string().optional(),
})

export type WorkerConfig = z.output<typeof workerConfig>
