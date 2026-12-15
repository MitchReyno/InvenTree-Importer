/** A claim older than the decoder's outer watchdog plus grace was left by a killed worker. */
export const CLAIM_EXPIRY_MS = 2 * 60 * 1000
/** Wait before attempt two, then three; a third interruption ends automatic retries. */
export const BACKOFF_MS = [10 * 60 * 1000, 60 * 60 * 1000]
export const MAX_ATTEMPTS = 3
