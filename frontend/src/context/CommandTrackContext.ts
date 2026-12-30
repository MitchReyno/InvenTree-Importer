import { createContext, useContext } from 'react'

/** Runs a command, telling the open batch until it is answered. */
export type TrackCommand = <T>(command: () => Promise<T>) => Promise<T>

/** Outside a batch a command simply runs. */
export const CommandTrackContext = createContext<TrackCommand>((command) => command())

export function useTrackCommand() {
  return useContext(CommandTrackContext)
}
