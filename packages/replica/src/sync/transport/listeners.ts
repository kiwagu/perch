/** The listeners of one kind of event: each hears every event emitted after it was added, until it is removed. */
export class Listeners<T> {
  readonly #listeners = new Set<(event: T) => void>()

  /** Adds `listener`; answers the function that removes it. */
  add(listener: (event: T) => void): () => void {
    this.#listeners.add(listener)

    return () => {
      this.#listeners.delete(listener)
    }
  }

  emit(event: T): void {
    for (const listener of [...this.#listeners]) {
      listener(event)
    }
  }
}
