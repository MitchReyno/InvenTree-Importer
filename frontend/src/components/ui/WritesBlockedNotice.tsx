import { AccessNotice } from '#/components/access/AccessNotice'
import { useAccessControl } from '#/context/AccessContext'
import { useBoundaryHandoff, useWritesBlocked } from '#/context/WriteGateContext'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import { useHeldPendingMessages } from '#/processing/pending-messages'
import { useHeldPendingSends, type PendingSend } from '#/processing/pending-sends'
import { Banner } from './Banner'
import { Button } from './Button'

/**
 * Why this page can no longer save, while it can't. The app shows it above the page, and every
 * modal shows it too, since an open modal hides the page behind it.
 */
export function WritesBlockedNotice() {
  const blocked = useWritesBlocked()
  const handoff = useBoundaryHandoff()
  const kept = useHeldPendingMessages()
  const sends = useHeldPendingSends()

  const toCopy = (status: (send: PendingSend) => boolean) =>
    sends.filter(status).map(({ key, text }) => ({ key, text }))

  // A refused message was never queued, so it is unsent too.
  const heldMessages = [
    ...kept.filter(({ sent }) => !sent).map(({ id, text }) => ({ key: id, text })),
    ...toCopy(({ status }) => status === 'refused'),
  ]
  // What went out may be queued, whichever store keeps it.
  const heldSends = [
    ...toCopy(({ status }) => status !== 'refused'),
    ...kept.filter(({ sent }) => sent).map(({ id, text }) => ({ key: id, text })),
  ]
  const access = useAccessControl()
  if (blocked === null) {
    return null
  }
  if (blocked === 'no_access') {
    // An access page or cover says it instead, where the workspace isn't shown.
    return access?.page.view === 'paused' ? (
      <div role="alert">
        <AccessNotice access={access} />
      </div>
    ) : null
  }

  return (
    <div role="alert">
      <Banner tone="warn">
        {blocked === 'update_required'
          ? 'This app needs an update, so it can no longer save changes. Copy or discard your unsaved input, then reload the page.'
          : blocked === 'history_changed'
            ? 'Intake’s database was restored from a backup, so this page’s data is out of date and nothing can be saved. Copy any unsaved input you need, then load the restored data.'
            : // TODO(#453): distinguish database absent from database connected after no-database startup so the banner advises reloading.
              'Intake is running without its database, so changes can’t be saved. Copy any input you need to keep.'}
      </Banner>
      {isBoundaryBlock(blocked) && heldMessages.length > 0 && (
        <div role="region" aria-label="Unsent drafts">
          <p>Unsent drafts (copy any text you need before discarding):</p>
          <ul>
            {heldMessages.map((draft) => (
              <li key={draft.key}>{draft.text}</li>
            ))}
          </ul>
        </div>
      )}
      {isBoundaryBlock(blocked) && heldSends.length > 0 && (
        <div role="region" aria-label="Unconfirmed messages">
          <p>Unconfirmed messages (copy any text you need before discarding):</p>
          <ul>
            {heldSends.map((send) => (
              <li key={send.key}>{send.text}</li>
            ))}
          </ul>
        </div>
      )}
      {handoff &&
        (handoff.state === 'failed' ? (
          <Button onClick={handoff.onRetry}>Retry connection</Button>
        ) : (
          <Button onClick={handoff.onLoad} disabled={handoff.state !== 'read'}>
            Discard unsaved input and load the restored data
          </Button>
        ))}
    </div>
  )
}
