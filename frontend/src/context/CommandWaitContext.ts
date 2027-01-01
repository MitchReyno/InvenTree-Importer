import { createContext, useContext } from 'react'

/** Why the workspace's commands wait, while its own read is still to land; undefined otherwise. */
export const CommandWaitContext = createContext<string | undefined>(undefined)

export function useCommandWait() {
  return useContext(CommandWaitContext)
}
