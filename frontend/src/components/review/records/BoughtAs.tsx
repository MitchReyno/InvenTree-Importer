import { useState } from 'react'
import styled from 'styled-components'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { Banner, Button, Small } from '#/components/ui'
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
import type { Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  readBoughtAs: NonNullable<RecordsClient['boughtAs']>
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** Which supplier part a lot goes on the batch's purchase order as, and the operator's say in it. */
export function BoughtAs({ batch, lotId, readBoughtAs, save, disabled, report }: Props) {
  const { boughtAs, closed, failed, ready, fetching, readAgain } = useLotBoughtAs(
    readBoughtAs,
    batch.id,
    lotId,
    batch.revision,
  )
  // An unsaved choice lives in the editor, so a failed read leaves the last one shown.
  const [last, setLast] = useState<BoughtAsRead>()
  if (boughtAs?.state === 'not_ordered' || (closed && !boughtAs)) {
    return null
  }
  const read = boughtAs?.state === 'read' ? boughtAs : last
  if (read !== last) {
    setLast(read)
  }
  return (
    <Section aria-label="Bought as">
      <Heading>Bought as</Heading>
      <div role="status">
        {!read && !failed && <Small>Reading the Part’s supplier parts from InvenTree…</Small>}
        {read && <Small>{boughtAsText(read)}</Small>}
      </div>
      {read && usesPlaceholder(read) && <Small>{MADE_UP}</Small>}
      {failed && (
        <div role="alert">
          <Banner
            tone="warn"
            action={
              <Button size="sm" disabled={fetching} onClick={() => void readAgain()}>
                Read InvenTree again
              </Button>
            }
          >
            InvenTree couldn’t show the Part’s supplier parts, so what this lot was bought as can’t
            be chosen yet.
          </Banner>
        </div>
      )}
      {read && offersChoice(read) && (
        <BoughtAsEditor
          batch={batch}
          lotId={lotId}
          read={read}
          ready={ready && !failed}
          save={save}
          disabled={disabled}
          report={report}
        />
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

const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`
