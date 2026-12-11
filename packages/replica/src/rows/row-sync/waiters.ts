/** Those waiting for a change: each wait ends at the next change, or after its time. */
export class Waiters {
  readonly #waiting = new Set<() => void>()

  /** Resolves at the next `wake`, or after `ms`. */
  wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.#waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)

      this.#waiting.add(done)
    })
  }

  /** Something changed: every wait ends. */
  wake(): void {
    for (const done of [...this.#waiting]) {
      done()
    }
  }
}
