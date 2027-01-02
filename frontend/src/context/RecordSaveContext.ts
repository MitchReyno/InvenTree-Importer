import { createContext, useContext } from 'react'

/** Loads the current batch without touching record drafts, so a refused save can be retried. */
export const ReloadContext = createContext<(() => Promise<boolean>) | undefined>(undefined)

/** Nothing in the form can be saved again, so it offers no reload for a refused save. */
export const ClosedFormContext = createContext(false)

/** One record save at a time: the batch sends one edit, so every Save waits for it. */
export const SavingContext = createContext<{
  saving: boolean
  setSaving: (value: boolean) => void
}>({
  saving: false,
  setSaving: () => {},
})

export function useRecordReload() {
  return useContext(ReloadContext)
}

export function useFormClosed() {
  return useContext(ClosedFormContext)
}

/** The reload to offer after a refused save: none in a form that can't be saved. */
export function useRetryReload() {
  const closed = useFormClosed()
  const reload = useRecordReload()
  return closed ? undefined : reload
}

export function useRecordSaving() {
  return useContext(SavingContext)
}
