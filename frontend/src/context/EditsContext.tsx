import { createContext, useContext } from 'react'
import type { Edits } from '#/edits/edits'

/** The unsaved edits of the open batch, held above every form that draws one. */
export const EditsContext = createContext<Edits | null>(null)

/** The open batch's unsaved edits; only components rendered inside a batch may call it. */
export function useEdits() {
  const edits = useContext(EditsContext)
  if (!edits) {
    throw new Error('useEdits needs an EditsContext')
  }

  return edits
}
