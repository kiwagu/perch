/**
 * The restart step of a load run: with every device still connected the run stops its gateway,
 * keeps it down for `--restart-down` seconds (none by default), starts a new one on the same port
 * and measures how the devices come back. The devices are raw protocol clients, so each gets the
 * transport's reconnect loop (`reconnect.ts`).
 */

import {
  type CpuSample,
  containerCpuReader,
  formatRestartRow,
  procStats,
  RESTART_HEADER,
  type RestartReport,
  restartReport,
  sampleCpu,
} from '../metrics'

import { cameBack, notBack, notCaughtUp } from './catch-up'
import { liveSims } from './devices'
import { startGateway, stopGateway } from './gateway'
import { outage, restartDeadline } from './outage'
import { pause } from './pacing'
import { reconnectSim } from './sim-reconnect'
import { fail, type Restart, type Run, resetCounters, type Sim } from './state'

const RESTART_POLL_MS = 100

/** Waits until no device is waiting to come back, or until `signal` aborts, the deadline. */
async function untilBack(restart: Restart, signal: AbortSignal): Promise<void> {
  const waiting = (): boolean => [...restart.devices.values()].includes('waiting')

  while (waiting() && !signal.aborted) await pause(RESTART_POLL_MS, signal)
}

/**
 * Waits until every device in `back` is caught up with its rows (`notCaughtUp`), or until
 * `signal` aborts, the deadline; a device ended meanwhile is not waited for, and still counts.
 */
async function untilCaughtUp(
  restart: Restart,
  back: ReadonlySet<Sim>,
  signal: AbortSignal,
): Promise<void> {
  const behind = (): boolean =>
    [...back].some(
      (sim) =>
        restart.devices.get(sim) !== 'ended' &&
        notCaughtUp(new Set([sim]), restart.devices, rowCompleteOf) > 0,
    )

  while (behind() && !signal.aborted) await pause(RESTART_POLL_MS, signal)
}

const rowCompleteOf = (sim: Sim): boolean => sim.rowComplete

/** How many devices of the step stand as `standing`. */
function count(restart: Restart, standing: 'ended'): number {
  return [...restart.devices.values()].filter((value) => value === standing).length
}

/**
 * Restarts the gateway under the devices that are live and measures the return, printing the
 * step's header and row; `undefined`, with a note, when no device is live to be brought back.
 * Once the old gateway has exited the port stays free for the run's down time, then the new
 * gateway starts. The deadline is set when the down time ends, 120 s after it (after the stop
 * when there is none), and a timer at it aborts the loops: an open still waiting for its welcome
 * is cancelled and its socket closed, and a welcome after the deadline does not count. A new
 * gateway that does not start throws. The restart stays marked on the run: what the devices
 * receive after it no longer feeds the latency book. Once the welcomes are in and measured, the
 * step waits on, within the same deadline, for each device that came back to catch up with its
 * rows, and counts those that did not.
 */
export async function runRestart(run: Run): Promise<RestartReport | undefined> {
  const old = run.gateway ?? fail('no gateway to restart')
  // Docker is asked first: a device can retire while it answers, and nothing may be awaited
  // between taking the live devices, routing their closes and stopping the gateway.
  const readSurreal = run.args.surrealContainer
    ? await containerCpuReader(run.args.surrealContainer)
    : undefined
  const devices = liveSims(run)

  if (devices.length === 0) {
    console.log('load: restart: no device is live, so none is brought back: skipped')

    return undefined
  }

  const abort = new AbortController()
  const loops: Promise<void>[] = []
  const downMs = run.args.restartDown * 1000
  const stoppedAt = performance.now()
  const restart: Restart = {
    devices: new Map(devices.map((sim) => [sim, 'waiting'])),
    // Known once the down time is over; the loops read it as each welcome comes.
    deadlineAt: Number.POSITIVE_INFINITY,
    failedHellos: 0,
    lastWelcomeAt: undefined,
    welcomed: new Set(),
    onClose: (sim, code) => {
      if (restart.devices.has(sim) && !abort.signal.aborted) {
        loops.push(reconnectSim(run, restart, sim, code, abort.signal))
      }
    },
  }
  // The new gateway's sampler starts at its spawn, which the start reports.
  const sampled: { gateway?: () => CpuSample[] } = {}

  resetCounters(run.counters)
  run.restart = restart

  const stopSurrealSamples = readSurreal ? sampleCpu(readSurreal) : undefined
  let cutoff: ReturnType<typeof setTimeout> | undefined

  try {
    // The stop sends its SIGTERM at once: t0 is the instant taken above.
    const gateway = await outage(
      {
        stop: () => stopGateway(old),
        start: (heldUntil) => {
          restart.deadlineAt = restartDeadline({ stoppedAt, heldUntil, downMs })
          cutoff = setTimeout(() => abort.abort(), restart.deadlineAt - performance.now())

          return startGateway(run.args, (child) => {
            run.gateway = child
            sampled.gateway = sampleCpu(() => procStats(child.pid).cpuSeconds)
          })
        },
      },
      downMs,
    )
    const healthyAt = performance.now()

    await untilBack(restart, abort.signal)

    // Taken at the welcomes, as before the rows: the rows' catch-up stays out of these.
    const measure = {
      devices: devices.length,
      stoppedAt,
      healthyAt,
      lastWelcomeAt: restart.lastWelcomeAt,
      failedHellos: restart.failedHellos,
      gatewayCpu: sampled.gateway?.() ?? [],
      surrealCpu: stopSurrealSamples?.() ?? [],
      gatewayRssMiB: procStats(gateway.pid).rssMiB,
      notBack: notBack(restart.devices, restart.welcomed),
      ended: count(restart, 'ended'),
    }

    // The devices that came back by the welcomes: each counts until it is caught up, even when
    // its socket closes again or it is ended, before the measure or during the catch-up.
    const back = cameBack(restart.welcomed)

    await untilCaughtUp(restart, back, abort.signal)

    const report = restartReport({
      ...measure,
      notCaughtUp: notCaughtUp(back, restart.devices, rowCompleteOf),
    })

    console.log('')
    console.log(RESTART_HEADER)
    console.log(formatRestartRow(report))

    if (run.counters.errors > 0) {
      console.log(`load: restart: the devices counted ${run.counters.errors} errors after it`)
    }

    return report
  } finally {
    clearTimeout(cutoff)
    abort.abort()
    sampled.gateway?.()
    stopSurrealSamples?.()
    await Promise.allSettled(loops)
  }
}
