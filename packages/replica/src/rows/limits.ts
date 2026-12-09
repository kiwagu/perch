/**
 * The sizes and the time the row path keeps to. The socket refuses a frame over 4 MiB before any
 * handler reads it, so every row frame stays well under that: a document larger than one frame
 * travels as parts of one frame each.
 */

/** The most bytes one row frame (a message, or one of its parts) takes on the socket. */
export const ROW_FRAME_BYTES = 256 * 1024

/**
 * The most bytes a device's encoded `rows-subscribe` takes: past it the device clears its rows of
 * that organisation and subscribes empty, keeping its outbox.
 */
export const ROW_INVENTORY_LIMIT_BYTES = 3 * 1024 * 1024

/** How long one unit's next frame may wait for the socket to drain before the gateway closes it. */
export const ROW_UNIT_STALL_MS = 30_000
