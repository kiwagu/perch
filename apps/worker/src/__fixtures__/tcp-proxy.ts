/**
 * A TCP proxy between the worker and the stand's SurrealDB that a spec can take down and bring
 * back, as a database restart or a network outage would: down, it cuts every connection and
 * refuses new ones; up, it listens again on the same port.
 */

import type { Socket, TCPSocketListener } from 'bun'

interface Side {
  peer?: Socket<Side>
  readonly pending: Uint8Array[]
}

export interface TcpProxy {
  /** The proxy's WebSocket RPC endpoint. */
  readonly url: string
  down(): void
  up(): void
}

/** A proxy on a free port of this host that forwards to `target` (`host:port`). */
export function tcpProxy(target: { readonly hostname: string; readonly port: number }): TcpProxy {
  const sockets = new Set<Socket<Side>>()
  const listen = (port: number): TCPSocketListener<Side> =>
    Bun.listen<Side>({
      hostname: '127.0.0.1',
      port,
      socket: {
        async open(client) {
          sockets.add(client)
          client.data = { pending: [] }

          const upstream = await Bun.connect<Side>({
            ...target,
            socket: {
              data: (_socket, chunk) => {
                client.write(chunk)
              },
              close: () => {
                client.end()
              },
              error: () => {
                client.end()
              },
            },
          })

          upstream.data = { peer: client, pending: [] }
          client.data.peer = upstream

          for (const chunk of client.data.pending.splice(0)) {
            upstream.write(chunk)
          }
        },
        data(client, chunk) {
          if (client.data.peer === undefined) {
            client.data.pending.push(new Uint8Array(chunk))
          } else {
            client.data.peer.write(chunk)
          }
        },
        close(client) {
          sockets.delete(client)
          client.data.peer?.end()
        },
        error(client) {
          client.data.peer?.end()
        },
      },
    })
  const state = { listener: listen(0) }
  const port = state.listener.port

  return {
    url: `ws://127.0.0.1:${port}/rpc`,
    down: () => {
      state.listener.stop(true)

      for (const socket of sockets) {
        socket.data.peer?.end()
        socket.end()
      }

      sockets.clear()
    },
    up: () => {
      state.listener = listen(port)
    },
  }
}
