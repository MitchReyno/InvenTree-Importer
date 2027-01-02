import { useState, type RefObject } from 'react'
import styled from 'styled-components'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { Banner, Button, Small } from '#/components/ui'
import { ReloadContext, useRecordReload } from '#/context'
import { useFocusOnLeaving } from '#/navigation/focus-after'
import {
  boughtAsText,
  MADE_UP,
  offersChoice,
  usesPlaceholder,
  type BoughtAsRead,
} from '#/records/bought-as'
import type { RecordsClient } from '#/records/useBatchRecords'
import { useLotBoughtAs } from '#/records/useLotBoughtAs'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { BoughtAsEditor } from './BoughtAsEditor'
import { KeptNotice } from './KeptNotice'
import type { Save } from './draft'
import { useKeptForm } from './useKeptForm'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  /** The lot goes on the batch's purchase order in a round still to come. */
  ordered: boolean
  /** Absent while it can’t be read. */
  readBoughtAs?: RecordsClient['boughtAs']
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
  /** The batch no longer has the lot's record, whose own notice says so. */
  dropped: boolean
  /** The record's title, which takes the focus when this section goes with it. */
  recordTitle: RefObject<HTMLElement | null>
}

/**
 * Which supplier part a lot goes on the batch's purchase order as, and the operator's say in it. An
 * unsaved choice stays once there is none to make, so render this for every lot.
 */
export function BoughtAs({
  batch,
  lotId,
  ordered: goesOnOrder,
  readBoughtAs,
  save,
  disabled,
  report,
  dropped,
  recordTitle,
}: Props) {
  const ordered = goesOnOrder && readBoughtAs !== undefined
  const { boughtAs, earlier, closed, failed, ready, fetching, readAgain } = useLotBoughtAs(
    readBoughtAs,
    batch.id,
    lotId,
    batch.revision,
    ordered,
  )
  const { ref } = useFocusOnLeaving(recordTitle)
  const reload = useRecordReload()
  // The section can outlast its form, to say what the lot is bought as.
  const { ref: formRef } = useFocusOnLeaving(recordTitle)
  // A failed read leaves the last one shown, unless the lot has left the order since.
  const [last, setLast] = useState<BoughtAsRead>()
  const standing = ordered && boughtAs?.state !== 'not_ordered' ? last : undefined
  const read = boughtAs?.state === 'read' && ordered && !(earlier && !last) ? boughtAs : standing
  if (read !== last) {
    setLast(read)
  }
  const offered = ordered && boughtAs?.state !== 'not_ordered' && !(closed && !boughtAs)
  const form = useKeptForm(offered && read && offersChoice(read) ? { batch, read } : null, report)
  if (!offered && !form.shown) {
    return null
  }
  return (
    <Section ref={ref} aria-label="Bought as">
      <Heading>Bought as</Heading>
      <div role="status">
        {offered && !read && !failed && (
          <Small>Reading the Part’s supplier parts from InvenTree…</Small>
        )}
        {offered && read && <Small>{boughtAsText(read)}</Small>}
      </div>
      {offered && read && usesPlaceholder(read) && <Small>{MADE_UP}</Small>}
      {offered && failed && (
        <div role="alert">
          <Banner
            tone="warn"
            action={
              <Button size="sm" disabled={fetching} onClick={() => void readAgain()}>
                Read again
              </Button>
            }
          >
            What this lot could have been bought as wasn’t read, so it can’t be chosen yet.
          </Banner>
        </div>
      )}
      {form.shown && (
        <Choice ref={formRef}>
          {form.closed && !dropped && (
            <KeptNotice
              why="What this lot was bought as can’t be chosen now."
              onDiscard={form.discard}
            />
          )}
          <ReloadContext.Provider value={form.closed ? undefined : reload}>
            <BoughtAsEditor
              {...form.shown}
              lotId={lotId}
              latest={read}
              ready={ready && !failed}
              save={save}
              disabled={disabled || form.closed}
              report={form.reportFor('choice')}
            />
          </ReloadContext.Provider>
        </Choice>
      )}
    </Section>
  )
}

const Section = styled.section`
  display: grid;
  gap: ${space[4]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
`

/** Only tells where the focus is, so the form is laid out as part of its section. */
const Choice = styled.div`
  display: contents;
`

const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`
