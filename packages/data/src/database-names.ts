/**
 * The names the server's databases go by, which every process that opens them shares: the
 * namespace that holds the platform's databases, and in it the central database (accounts,
 * organisations, the server's copy of the private regions, the background jobs).
 */

/** The namespace every database of the application lives in. */
export const NAMESPACE = 'app'

/** The central database: accounts, and the server's copy of the regions. */
export const DIRECTORY = 'directory'
