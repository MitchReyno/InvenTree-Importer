import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Banner, Button, Small } from '#/components/ui'
import { useReportRefreshing } from '#/context'
import { heldCompanyParts, heldParameters, type Held } from '#/records/part-holdings'
import { useExistingPart, type ExistingPartState } from '#/records/useExistingPart'
import type { RecordsClient } from '#/records/useBatchRecords'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { LotPartChanges } from './LotPartChanges'
import type { Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  /** The Part its lots use, as decided in Match. */
  target: NonNullable<BatchRecordDto['match_target']>
  /** Reads what the Part holds; absent while the page only shows what it last read. */
  readPart: RecordsClient['existingPart']
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

const rowsOf = <Row,>(held: Held<Row> | undefined) => (held && 'rows' in held ? held.rows : null)

function readProblem(state: ExistingPartState, name: string) {
  if (state === 'failed') {
    return `${name} couldn’t be read from InvenTree, so nothing on it can be changed yet.`
  }
  return state === 'closed'
    ? `InvenTree can’t be read until this page is reloaded, so nothing on ${name} can be changed.`
    : null
}

/**
 * What one approval changes on an existing Part beyond filling gaps: new values for parameters it
 * has, and company parts to add. It reads the Part each time its record is opened.
 */
export function ExistingPartChanges({
  batch,
  record,
  target,
  readPart,
  save,
  disabled,
  reportFor,
}: Props) {
  const { name } = target
  // Where the changes can't be applied, those confirmed earlier are shown so they can be cleared.
  const unapplied = record.part_changes_unapplied === true
  const { holdings, state, ready, fetching, readAgain } = useExistingPart(
    readPart,
    batch.id,
    target.part_pk,
    !unapplied,
  )
  useReportRefreshing(holdings !== undefined && fetching)
  if (state === 'off' && !record.part_changes?.length) {
    return null
  }
  const parameters = holdings && heldParameters(holdings, name)
  const manufacturer = holdings && heldCompanyParts(holdings, 'manufacturer', name)
  const supplier = holdings && heldCompanyParts(holdings, 'supplier', name)
  const reasons = new Set(
    [parameters, manufacturer, supplier].flatMap((held) =>
      held && 'why' in held ? [held.why] : [],
    ),
  )
  const problem = readProblem(state, name)
  const held = {
    parameters: rowsOf(parameters),
    manufacturer: rowsOf(manufacturer),
    supplier: rowsOf(supplier),
  }
  return (
    <Section aria-label={`Changes to ${name}`}>
      <Head>
        <Heading>Changes to {name}</Heading>
        {(state === 'read' || state === 'failed') && (
          <Button size="sm" variant="ghost" disabled={fetching} onClick={() => void readAgain()}>
            Read InvenTree again
          </Button>
        )}
      </Head>
      <Small>
        One approval makes the changes confirmed here to the Part InvenTree already has.
      </Small>
      {state === 'reading' && <Small role="status">Reading {name} from InvenTree…</Small>}
      {problem && (
        <div role="alert">
          <Banner tone="warn">{problem}</Banner>
        </div>
      )}
      {[...reasons].map((reason) => (
        <Banner key={reason} tone="info">
          {reason}
        </Banner>
      ))}
      {target.lot_ids.map((lotId) => (
        <LotPartChanges
          key={lotId}
          batch={batch}
          record={record}
          target={target}
          lotId={lotId}
          heading={
            target.lot_ids.length > 1
              ? (batch.lots.find((lot) => lot.id === lotId)?.label ?? 'A lot no longer here')
              : undefined
          }
          held={held}
          ready={ready}
          save={save}
          disabled={disabled}
          reportFor={reportFor}
        />
      ))}
    </Section>
  )
}

const Section = styled.section`
  display: grid;
  gap: ${space[5]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
`

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[3]};
`

const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`
