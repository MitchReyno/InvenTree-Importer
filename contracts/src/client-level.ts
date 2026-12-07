/**
 * The write contract a browser build speaks. Every Intake API request names it, and a server
 * refuses a write from any level it doesn't support, older or newer, before changing anything.
 * A PR that changes what a write means moves it, so a tab left open across a deploy or a rollback
 * of the same live protocol can't send a write the server reads differently.
 */
export const CLIENT_LEVEL = 2
export const CLIENT_LEVEL_HEADER = 'x-intake-client-level'
/** Marks a refusal of an unsupported client level, so the browser latches update-required. */
export const UPDATE_REQUIRED_HEADER = 'x-intake-update-required'
