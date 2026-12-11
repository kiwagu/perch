/** Bytes as the database driver gives them back, as an array of bytes of their own; none for any other value. */
export function bytesOf(value: unknown): Uint8Array<ArrayBuffer> | undefined {
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value)
  }

  return value instanceof ArrayBuffer ? new Uint8Array(value) : undefined
}
