import { useState } from 'react'

import { Button } from '#/components/ui'

import { RawOutputDialog, type RawOutputReader } from './RawOutputDialog'

/**
 * Opens an attempt's raw output. It owns the dialog, so the dialog and the text it read go when
 * the button does, as when the debug block holding it closes.
 */
export function RawOutputButton({
  attemptId,
  reader,
  subject,
}: {
  attemptId: string
  reader: RawOutputReader
  /** Names the session where several rows offer the button. */
  subject?: string
}) {
  // The attempt the operator opened, kept so a row that moves to a new attempt doesn't switch it.
  const [openFor, setOpenFor] = useState<string>()

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={subject ? `Raw output: ${subject}` : undefined}
        onClick={() => setOpenFor(attemptId)}
      >
        Raw output
      </Button>
      {openFor && (
        <RawOutputDialog
          attemptId={openFor}
          reader={reader}
          onClose={() => setOpenFor(undefined)}
        />
      )}
    </>
  )
}
