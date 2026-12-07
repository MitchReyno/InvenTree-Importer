import { CLIENT_LEVEL, CLIENT_LEVEL_HEADER } from '@invimport/contracts'

/** The header a current browser build sends; a write without it is refused as update-required. */
export const clientLevel = { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL) }
