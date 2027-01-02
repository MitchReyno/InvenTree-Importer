import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { Toast } from '#/components/ui/Toast'

/** With `alert`, the toast says something didn't happen, and is announced at once. */
type Confirm = (message: string, options?: { alert?: boolean }) => void

const ConfirmationContext = createContext<Confirm>(() => {})

/**
 * Owns the confirmation toast above revision-keyed screens, so the reload a confirmed command
 * causes does not unmount its confirmation.
 */
export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<{ id: number; message: string; alert?: boolean } | null>(null)
  const confirm = useCallback<Confirm>(
    (message, options) =>
      setShown((previous) => ({ id: (previous?.id ?? 0) + 1, message, ...options })),
    [],
  )
  return (
    <ConfirmationContext.Provider value={confirm}>
      {children}
      {shown && (
        <Toast
          key={shown.id}
          message={shown.message}
          alert={shown.alert}
          onDismiss={() => setShown(null)}
        />
      )}
    </ConfirmationContext.Provider>
  )
}

/** Raises a confirmation; outside a provider it does nothing. */
export function useConfirmation() {
  return useContext(ConfirmationContext)
}
