// Erasable TypeScript with no imports: the .cjs dev scripts load it through Node's type stripping.

/** What API requests share. A page asks for many images at once, and its own reads wait with them. */
export const HTTP_CONNECTIONS = 4

/** The Match sweep's own pool: one listening for commits, one for its work. */
export const MATCH_SWEEP_CONNECTIONS = 2
