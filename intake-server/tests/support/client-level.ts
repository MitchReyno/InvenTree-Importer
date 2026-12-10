import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  READ_LEVEL,
  READ_LEVEL_HEADER,
} from '@invimport/contracts'

/**
 * The headers a current browser build sends: a write without its level is refused as
 * update-required, and a read without its read level gets the shape older builds read.
 */
export const clientLevel = {
  [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
  [READ_LEVEL_HEADER]: String(READ_LEVEL),
}

/** Levels of the builds either side of this one, and none at all, which are all refused. */
export const outdatedLevels: Record<string, string>[] = [
  {},
  { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL - 1) },
  { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL + 1) },
]
