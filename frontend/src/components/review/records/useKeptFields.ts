import { useCallback, useState } from 'react'
import type { AskingField } from '@invimport/contracts'

/** The fields with an unsaved answer, whose rows stay when their questions close. */
export function useKeptFields() {
  const [kept, setKept] = useState<ReadonlySet<AskingField>>(new Set())

  const onKept = useCallback((field: AskingField, keep: boolean) => {
    setKept((fields) => {
      if (fields.has(field) === keep) {
        return fields
      }
      return new Set(keep ? [...fields, field] : [...fields].filter((item) => item !== field))
    })
  }, [])

  return { kept, onKept }
}
