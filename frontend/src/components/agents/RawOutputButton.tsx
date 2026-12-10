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
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={subject ? `Raw output: ${subject}` : undefined}
        onClick={() => setOpen(true)}
      >
        Raw output
      </Button>
      {open && (
        <RawOutputDialog attemptId={attemptId} reader={reader} onClose={() => setOpen(false)} />
      )}
    </>
  )
}
