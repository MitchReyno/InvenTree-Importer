import { CLIENT_LEVEL, CLIENT_LEVEL_HEADER } from '@invimport/contracts'

/** The header a current browser build sends: a write without its level is refused as update-required. */
export const clientLevel = {
  [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
}

/** Levels of the builds either side of this one, and none at all, which are all refused. */
export const outdatedLevels: Record<string, string>[] = [
  {},
  { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL - 1) },
  { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL + 1) },
]
