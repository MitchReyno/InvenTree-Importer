import { batchSupplierDraftId, supplierDraft, type CaptureSnapshotDto } from '@invimport/contracts'
import { Link, Small } from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'

type Props = {
  batch: CaptureSnapshotDto
  draftId: string
  /** A round made it, so it is changed in InvenTree, as the round's own note says. */
  made: boolean
}

/** What a new supplier's record adds to its name: it is edited in Capture's settings, not here. */
export function SupplierDraftNote({ batch, draftId, made }: Props) {
  const draft = supplierDraft(batch, draftId)
  if (!draft) {
    return null
  }
  const chosen = batchSupplierDraftId(batch.settings_intent?.value) === draftId

  return (
    <>
      <Small>
        {draft.value.also_manufacturer && 'Also set as a manufacturer. '}
        {draft.value.logo ? 'It has a logo.' : 'It has no logo.'}
      </Small>
      {!made && (
        <Small>
          {chosen
            ? 'Change it in '
            : `Only Parts use it. To change it, add a new supplier named “${draft.value.name}” again in `}
          <Link href={batchHref(batch.id, { tab: 'capture' })}>Capture’s batch settings</Link>.
        </Small>
      )}
    </>
  )
}
