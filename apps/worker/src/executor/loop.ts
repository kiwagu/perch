import {
  type AttemptOutcome,
  type ClaimedJob,
  JOB_CODES,
  JOB_LIMITS,
  type JobExecutor,
} from '@workspace/jobs'
import type { Logger } from '@workspace/logger'
import type { Clock } from '@workspace/replica'

export interface ExecutorLoopOptions {
  readonly executor: JobExecutor
  readonly clock: Clock
  readonly log: Logger
}

/** One attempt the loop runs, from its claim until its promise settles. */
interface Attempt {
  readonly job: ClaimedJob
  readonly controller: AbortController
  /** Its promise settled. */
  settled: boolean
  /** Its cut fired: its outcome was written as `jobs:ATTEMPT_TIMEOUT`. */
  cut: boolean
  /** It stayed unsettled two minutes past its cut: its slot was freed. */
  abandoned: boolean
  /**
   * It stayed unsettled two minutes past its cut while four abandoned attempts were outstanding:
   * it keeps its slot until one of them settles and it can be abandoned in its place.
   */
  overdue: boolean
  /** Cancels its pending timer: the cut, then the bound past the cut. */
  cancelTimer: () => void
}

/** The reason the signals of the attempts a stopping worker aborts carry. */
const SHUTDOWN = 'worker stopping'

/**
 * Drives a worker's `JobExecutor` on its clock: a poll every five seconds, and at once when a slot
 * frees, takes back lost attempts and claims as many due jobs as there are free slots, four at
 * most; each attempt runs under its own signal, cut at a minute (written as `jobs:ATTEMPT_TIMEOUT`
 * while its slot stays held until its promise settles) and abandoned two minutes later
 * (`jobs:ATTEMPT_HUNG`, its slot freed); with four abandoned attempts outstanding it claims nothing
 * (`jobs:STALLED`). Stopping claims nothing more, aborts every running attempt, waits ten seconds
 * at most for the attempts and their endings, then writes nothing more: a job left running comes
 * back through its lease.
 */
export class ExecutorLoop {
  readonly #executor: JobExecutor
  readonly #clock: Clock
  readonly #log: Logger
  readonly #attempts = new Set<Attempt>()
  /** Overdue attempts waiting for room among the abandoned ones, the earliest first. */
  readonly #overdue: Attempt[] = []
  /** Attempts and endings under way, which a stop waits for. */
  readonly #inFlight = new Set<Promise<void>>()
  #running = 0
  #abandoned = 0
  #stopping = false
  #dropEndings = false
  #poll: Promise<void> | undefined
  #pollAgain = false
  #cancelPoll: (() => void) | undefined
  #stopped: Promise<void> | undefined

  constructor(options: ExecutorLoopOptions) {
    this.#executor = options.executor
    this.#clock = options.clock
    this.#log = options.log
  }

  /** Attempts holding a slot. */
  running(): number {
    return this.#running
  }

  /** Attempts abandoned past their cut whose promise has not settled yet. */
  abandoned(): number {
    return this.#abandoned
  }

  /** Polls at once, then every five seconds. */
  start(): void {
    this.#pollNow()
  }

  /** Stops claiming, aborts the running attempts and waits for them ten seconds at most. */
  stop(): Promise<void> {
    this.#stopped ??= this.#stop()

    return this.#stopped
  }

  async #stop(): Promise<void> {
    this.#stopping = true
    this.#cancelPoll?.()

    // Every running attempt is aborted at once and its cut disarmed: what it answers now is the
    // stop's doing, and a cut falling during the wait would charge the job a failure.
    for (const attempt of this.#attempts) {
      attempt.cancelTimer()
      attempt.controller.abort(SHUTDOWN)
    }

    let cancelDeadline = (): void => undefined
    const deadline = new Promise<void>((resolve) => {
      cancelDeadline = this.#clock.schedule(JOB_LIMITS.shutdownWaitMs, resolve)
    })

    // A poll under way launches nothing more (`#pollOnce`); the jobs it claimed keep their lease.
    await Promise.race([Promise.allSettled([this.#poll, ...this.#inFlight]), deadline])
    this.#dropEndings = true
    cancelDeadline()
  }

  #pollNow(): void {
    if (this.#stopping) {
      return
    }

    if (this.#poll !== undefined) {
      this.#pollAgain = true

      return
    }

    this.#cancelPoll?.()
    this.#cancelPoll = undefined
    this.#poll = this.#pollOnce().finally(() => {
      this.#poll = undefined

      if (this.#stopping) {
        return
      }

      const delay = this.#pollAgain ? 0 : JOB_LIMITS.pollMs

      this.#pollAgain = false
      this.#cancelPoll = this.#clock.schedule(delay, () => this.#pollNow())
    })
  }

  async #pollOnce(): Promise<void> {
    const recovered = await this.#executor.recover()

    if (recovered.isErr()) {
      this.#log.error({ code: recovered.error.code }, 'could not take back lost jobs')
    }

    if (this.#stopping) {
      return
    }

    if (this.#abandoned >= JOB_LIMITS.abandoned) {
      this.#log.warn({ code: JOB_CODES.stalled, abandoned: this.#abandoned }, 'claiming nothing')

      return
    }

    const claimed = await this.#executor.claim(JOB_LIMITS.running - this.#running)

    if (claimed.isErr()) {
      this.#log.error({ code: claimed.error.code }, 'could not claim jobs')

      return
    }

    if (this.#stopping) {
      // The stop began while the claim was under way: the jobs it took are left to their leases.
      this.#log.info({ jobs: claimed.value.length }, 'claimed jobs left to their leases')

      return
    }

    for (const job of claimed.value) {
      this.#launch(job)
    }
  }

  #launch(job: ClaimedJob): void {
    const attempt: Attempt = {
      job,
      controller: new AbortController(),
      settled: false,
      cut: false,
      abandoned: false,
      overdue: false,
      cancelTimer: () => undefined,
    }

    this.#attempts.add(attempt)
    this.#running += 1
    attempt.cancelTimer = this.#clock.schedule(JOB_LIMITS.cutMs, () => this.#cut(attempt))
    void this.#track(
      this.#executor
        .attempt(job, attempt.controller.signal)
        .then((outcome) => this.#settle(attempt, outcome)),
    )
  }

  /** The attempt ran a minute: its signal aborts and its outcome is written as a timeout. */
  #cut(attempt: Attempt): void {
    if (attempt.settled || this.#stopping) {
      return
    }

    attempt.cut = true
    attempt.controller.abort(JOB_CODES.attemptTimeout)
    void this.#write(attempt.job, {
      kind: 'failed',
      failure: { code: JOB_CODES.attemptTimeout, terminal: false },
    })
    attempt.cancelTimer = this.#clock.schedule(JOB_LIMITS.hungMs, () => this.#abandon(attempt))
  }

  /**
   * The attempt is still unsettled two minutes past its cut: its slot is freed, unless four
   * abandoned attempts are outstanding already, when it keeps its slot until one of them settles.
   */
  #abandon(attempt: Attempt): void {
    if (attempt.settled) {
      return
    }

    if (this.#abandoned >= JOB_LIMITS.abandoned) {
      attempt.overdue = true
      this.#overdue.push(attempt)

      return
    }

    attempt.overdue = false
    attempt.abandoned = true
    this.#running -= 1
    this.#abandoned += 1
    this.#log.warn(
      { kind: attempt.job.kind, job: attempt.job.id, code: JOB_CODES.attemptHung },
      'attempt abandoned',
    )
    this.#pollNow()
  }

  async #settle(attempt: Attempt, outcome: AttemptOutcome): Promise<void> {
    attempt.settled = true
    attempt.cancelTimer()
    this.#attempts.delete(attempt)

    if (attempt.abandoned) {
      this.#abandoned -= 1

      // Room among the abandoned: the earliest overdue attempt takes it and frees its slot.
      const next = this.#overdue.shift()

      if (next !== undefined) {
        this.#abandon(next)
      }

      this.#pollNow()

      return
    }

    if (attempt.overdue) {
      this.#overdue.splice(this.#overdue.indexOf(attempt), 1)
    }

    this.#running -= 1

    // A failure that the stop's own abort caused is not the job's: its lease brings it back.
    const stopped = outcome.kind === 'failed' && attempt.controller.signal.reason === SHUTDOWN

    if (!attempt.cut && !stopped) {
      await this.#write(attempt.job, outcome)
    }

    this.#pollNow()
  }

  /** Ends the job with `outcome`, unless the stop's wait is over. */
  #write(job: ClaimedJob, outcome: AttemptOutcome): Promise<void> {
    if (this.#dropEndings) {
      return Promise.resolve()
    }

    const written = this.#executor.end(job, outcome).match(
      () => undefined,
      (error) => {
        this.#log.error({ kind: job.kind, job: job.id, code: error.code }, 'could not end a job')
      },
    )

    return this.#track(written)
  }

  #track(work: Promise<void>): Promise<void> {
    this.#inFlight.add(work)

    return work.finally(() => this.#inFlight.delete(work))
  }
}
