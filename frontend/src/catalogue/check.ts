import type { Standing } from '#/queries/standing'

/**
 * An edit made in InvenTree itself sends no hint, so what is shown from it is read again this often
 * while it shows, and says when it was last read.
 */
export const CATALOGUE_CHECK_MS = 60_000

/** When a shown InvenTree record was last read, and how that read stands. */
export type CatalogueCheck = {
  /** Epoch milliseconds. */
  at: number
  standing: Standing
  /** The last live hint about these records; a search answered before it may be out of date. */
  hint?: number
}
