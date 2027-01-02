import { useRef, type RefObject } from 'react'
import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { Banner, Button, Small } from '#/components/ui'
import { useReportRefreshing } from '#/context'
import { useDirtySources } from '#/operator/useDirtySources'
import { heldCompanyParts, heldParameters, type Held } from '#/records/part-holdings'
import {
  awayNotice,
  hasChanges,
  isUndecided,
  partLotKey,
  partLots,
  type PartLot,
} from '#/records/part-lots'
import { useLastShown, type LastShown } from '#/records/useLastShown'
import type { Unread } from '#/records/change-standing'
import { useExistingPart, type ExistingPartState } from '#/records/useExistingPart'
import type { RecordsClient } from '#/records/useBatchRecords'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { LotPartChanges, type BlockedRows, type HeldRows } from './LotPartChanges'
import { focusAfter, useFocusOnLeaving } from '#/navigation/focus-after'
import type { Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  /** The Part's record; its lots change a Part only while Match has decided they use one. */
  record: BatchRecordDto
  /** Reads what the Part holds; absent while the page only shows what it last read. */
  readPart: RecordsClient['existingPart']
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
  /** The batch no longer has this record, so only unsaved changes show, and nothing is applied. */
  dropped?: boolean
  /** The record's title, which takes the focus when this section goes with it. */
  recordTitle: RefObject<HTMLElement | null>
  /** Each lot's last round, for a lot with no change to say that it has it. */
  rounds?: ReadonlyMap<string, LotRoundDto>
}

const UNKNOWN: HeldRows & BlockedRows = { parameters: null, manufacturer: null, supplier: null }

const rowsOf = <Row,>(held: Held<Row> | undefined) => (held && 'rows' in held ? held.rows : null)

/** A list nothing can be changed in, or null when it can or the Part wasn't read. */
const blockedRows = <Row,>(
  held: Held<Row> | undefined,
  list: { rows: readonly Row[] } | null | undefined,
) => (held && 'why' in held ? { rows: list?.rows ?? null, rechecked: held.rechecked } : null)

/** `off` is a page that shows what it last read until it can read again. */
const UNREAD: Record<ExistingPartState, Unread> = {
  off: 'reading',
  reading: 'reading',
  closed: 'failed',
  failed: 'failed',
  read: null,
}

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
 * has, and company parts to add. It reads the Part each time its record is opened. A lot stays
 * while it has an unsaved change, whatever a later read leaves out, so render this for every Part.
 */
export function ExistingPartChanges({
  batch,
  record,
  readPart,
  save,
  disabled,
  reportFor,
  dropped = false,
  recordTitle,
  rounds,
}: Props) {
  const title = useRef<HTMLHeadingElement>(null)
  const { ref } = useFocusOnLeaving(recordTitle)
  const target = record.match_target
  const lots = useLastShown(record, partLots, partLotKey)
  const drafts = useDirtySources(reportFor('part-changes'))

  const isUnsaved = (lot: PartLot) => drafts.isDirty(partLotKey(lot))

  // Where the changes can't be applied, those confirmed earlier are shown so they can be cleared.
  const unapplied = record.part_changes_unapplied === true
  const { holdings, state, ready, fetching, readAgain } = useExistingPart(
    readPart,
    batch.id,
    target?.part_pk ?? '',
    target !== undefined && !unapplied,
  )
  useReportRefreshing(holdings !== undefined && fetching)
  const offered = state !== 'off' || Boolean(record.part_changes?.length)
  const shown = lots.filter(({ row, current }) => {
    const unsaved = isUnsaved(row)
    if (dropped) {
      return unsaved
    }
    if (current) {
      return offered || unsaved
    }
    return isUndecided(row, record)
      ? unsaved || !row.unapplied || row.changes.length > 0
      : hasChanges(row, unsaved)
  })
  if (!shown.length) {
    return null
  }
  // A lot headed without its Part is one of the record's own.
  const own = shown.find(({ row }) => isUndecided(row, record)) ?? shown[0]
  const name = target?.name ?? own.row.partName
  const parameters = holdings && heldParameters(holdings, name)
  const manufacturer = holdings && heldCompanyParts(holdings, 'manufacturer', name)
  const supplier = holdings && heldCompanyParts(holdings, 'supplier', name)
  const reasons = new Set(
    [parameters, manufacturer, supplier].flatMap((held) =>
      held && 'why' in held ? [held.why] : [],
    ),
  )
  const blocked = {
    parameters: blockedRows(parameters, holdings?.parameters),
    manufacturer: blockedRows(manufacturer, holdings?.manufacturer_parts),
    supplier: blockedRows(supplier, holdings?.supplier_parts),
  }
  const problem = readProblem(state, name)
  const held = {
    parameters: rowsOf(parameters),
    manufacturer: rowsOf(manufacturer),
    supplier: rowsOf(supplier),
  }

  const claimOf = (lotId: string) => {
    const round = rounds?.get(lotId)
    return round?.live ? round : undefined
  }

  const labelOf = (lotId: string) =>
    batch.lots.find((lot) => lot.id === lotId)?.label ?? 'a retired lot'

  function headingOf({ lotId, partName }: PartLot, current: boolean, undecided: boolean) {
    if (!current && !undecided) {
      return `${labelOf(lotId)} · ${partName}`
    }
    return record.lot_ids.length > 1 || shown.length > 1 ? labelOf(lotId) : undefined
  }

  return (
    <Section ref={ref} aria-label={`Changes to ${name}`}>
      <Head>
        <Heading ref={title} tabIndex={-1}>
          Changes to {name}
        </Heading>
        {(state === 'read' || state === 'failed') && (
          <Button size="sm" variant="ghost" disabled={fetching} onClick={() => void readAgain()}>
            Read InvenTree again
          </Button>
        )}
      </Head>
      {!dropped && !unapplied && shown.some(({ current }) => current) && (
        <Small>
          One approval makes the changes confirmed here to the Part InvenTree already has.
        </Small>
      )}
      <Status role="status">
        {state === 'reading' && <Small>Reading {name} from InvenTree…</Small>}
        {[...reasons].map((reason) => (
          <Banner key={reason} tone="info">
            {reason}
          </Banner>
        ))}
        {awayGroups(shown, record).map((group) => {
          const { tone, text } = awayNotice(group, record, { nameOf: labelOf, isUnsaved })
          return (
            <Banner key={partLotKey(group[0])} tone={tone}>
              {text}
            </Banner>
          )
        })}
      </Status>
      {problem && (
        <div role="alert">
          <Banner tone="warn">{problem}</Banner>
        </div>
      )}
      {shown.map(({ row, current }) => (
        <LotPartChanges
          key={partLotKey(row)}
          batch={batch}
          lot={row}
          current={current && !dropped}
          heading={headingOf(row, current, isUndecided(row, record))}
          fills={record.fills ?? []}
          held={current ? held : UNKNOWN}
          blocked={current ? blocked : UNKNOWN}
          unread={current ? UNREAD[state] : null}
          claim={row.changes.find((change) => change.claimed_by)?.claimed_by ?? claimOf(row.lotId)}
          ready={ready}
          save={save}
          disabled={disabled}
          report={drafts.forSource(partLotKey(row))}
          onGone={(pressed) => focusAfter(pressed, title.current)}
        />
      ))}
    </Section>
  )
}

/** The lots Records no longer decides for, by Part and by whether only the decision is missing. */
function awayGroups(shown: readonly LastShown<PartLot>[], record: BatchRecordDto): PartLot[][] {
  const groups = new Map<string, PartLot[]>()
  for (const { row, current } of shown) {
    if (!current) {
      const key = `${row.partPk}:${isUndecided(row, record)}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
  }
  return [...groups.values()]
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

/** Always there, even empty, so a reason that arrives later is announced. */
const Status = styled.div`
  display: grid;
  gap: ${space[3]};
  &:empty {
    position: absolute;
  }
`

const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`
