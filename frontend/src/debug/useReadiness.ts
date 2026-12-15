import { useMemo } from 'react'

import { intakeClient } from '@invimport/contracts/client'

import { useServerScope, useWriteGate } from '#/context'
import { sendToIntake } from '#/lifecycle/write-gate'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'

/** The local setup read; it runs only while `enabled`, so nothing is read until it is shown. */
export function useReadiness(enabled: boolean) {
  const scope = useServerScope()
  const gate = useWriteGate()
  // Through the gate, so a readiness read never shows another history's state.
  const client = useMemo(
    () => intakeClient(scope.origin, gate?.fetch ?? sendToIntake),
    [scope.origin, gate],
  )

  return useFreshRead({
    queryKey: serverQueryKey(scope, 'readiness'),
    queryFn: () => client.readiness(),
    enabled,
  })
}
