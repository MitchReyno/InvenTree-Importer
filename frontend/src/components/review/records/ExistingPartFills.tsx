import type { RefObject } from 'react'
import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Pill, Small } from '#/components/ui'
import { useDirtySources } from '#/operator/useDirtySources'
import { heldParameters } from '#/records/part-holdings'
import { waitsFor } from '#/records/part-lots'
import { fillRound, type ReadValue } from '#/records/round-standing'
import type { RecordsClient } from '#/records/useBatchRecords'
import { useExistingPart } from '#/records/useExistingPart'
import { useLastShown } from '#/records/useLastShown'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { StandingText } from './ChangeHead'
import { ParameterFillEditor } from './ParameterFillEditor'
import { focusAfter, useFocusOnLeaving } from '#/navigation/focus-after'
import type { Save } from './draft'

type Fill = NonNullable<BatchRecordDto['fills']>[number]
type ParameterFill = Fill & { lot_id: string; part_pk: string; template_pk: string }

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  /** Reads what the Part holds, once for this section and the changes below it. */
  readPart: RecordsClient['existingPart']
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
  /** The batch no longer has this record, so only unsaved changes show, and nothing is applied. */
  dropped?: boolean
  /** The record's title, which takes the focus when this section goes with it. */
  recordTitle: RefObject<HTMLElement | null>
}

/** A key parameter fill the operator can confirm: one naming its lot, Part and template. */
function confirmable(fill: Fill): fill is ParameterFill {
  return (
    fill.kind === 'parameter' &&
    fill.lot_id !== undefined &&
    fill.part_pk !== undefined &&
    fill.template_pk !== undefined
  )
}

const shownFills = ({ fills = [] }: BatchRecordDto) => fills

/** Whether a round stopped on, or kept, something the Part can have since, which only a read shows. */
const stoppedOnPart = ({ last_planned: round }: Fill) =>
  round?.outcome === 'kept' || (round?.outcome === 'not_made' && round.conflict !== undefined)

/** The Part is in the key, so a draft for one Part is never taken for another's. */
const fillKey = ({ kind, label, part_pk: part = '', lot_id: lot = '', template_pk }: Fill) =>
  [kind, part, lot, template_pk ?? label].join(':')

const DECISIONS: Record<NonNullable<BatchRecordDto['match_target']>['decision'], string> = {
  add_stock: 'Add stock to',
  fill_gaps: 'Fill what’s missing on',
}

const NO_LONGER_LISTED =
  'Records no longer lists this value to fill for the Part it was typed for. It is kept here until you discard it.'

const STATES: Record<NonNullable<BatchRecordDto['fills']>[number]['state'], string> = {
  // TODO(#1438): also shown for a Part InvenTree no longer has, which Prepare refuses.
  ready: 'One approval applies it',
  confirmed_unavailable: 'Confirmed; not applicable here yet',
  needs_confirmation: 'Waits for you',
  needs_file: 'Needs a file',
  needs_recheck: 'Check parameter',
}

/**
 * The existing Part a lot's Match decision targets, and what one approval can add to it: a
 * confirmed Part image, or under fill what's missing a confirmed datasheet or key parameter. On a
 * deployment that can't apply them, a confirmed one says so rather than promising approval does.
 * A value being typed stays once Records no longer lists it, so render this for every record.
 */
export function ExistingPartFills({
  batch,
  record,
  readPart,
  save,
  disabled,
  reportFor,
  dropped = false,
  recordTitle,
}: Props) {
  const target = record.match_target
  const { ref, section } = useFocusOnLeaving(recordTitle)
  const drafts = useDirtySources(reportFor('fills'))
  const rows = useLastShown(record, shownFills, fillKey)
    .map(({ row, current }) => ({ row, current: current && !dropped }))
    .filter(({ row, current }) => (current && target) || drafts.isDirty(fillKey(row)))
  const { holdings, state } = useExistingPart(
    readPart,
    batch.id,
    target?.part_pk ?? '',
    target !== undefined &&
      record.part_changes_unapplied !== true &&
      rows.some(({ row, current }) => current && confirmable(row) && stoppedOnPart(row)),
  )
  if (!target && !rows.length) {
    return null
  }
  // Each fill lot confirms its own key parameters, so with several the row names its lot. One no
  // longer listed may be of a lot that left, so it is named too.
  const fillLots = new Set(rows.flatMap(({ row }) => (row.lot_id ? [row.lot_id] : [])))

  const labelOf = (fill: Fill, current: boolean) => {
    const lot = fill.lot_id ? batch.lots.find((item) => item.id === fill.lot_id) : undefined
    return (fillLots.size > 1 || !current) && lot ? `${fill.label} · ${lot.label}` : fill.label
  }

  const parameters =
    holdings && state === 'read' ? heldParameters(holdings, target?.name ?? '') : undefined

  function readValue({ template_pk: template }: Fill): ReadValue | undefined {
    return parameters && 'rows' in parameters
      ? { value: parameters.rows.find((row) => row.template_pk === template)?.data.trim() }
      : undefined
  }

  function detailOf(fill: Fill, current: boolean, waits: boolean) {
    if (!current) {
      return NO_LONGER_LISTED
    }
    return waits
      ? `A change to this parameter is confirmed. Clear it under “Changes to ${target?.name}” before filling this in.`
      : fill.detail
  }

  return (
    <Section ref={ref} tabIndex={-1} aria-label="Match decision">
      <Small>
        {target
          ? `${DECISIONS[target.decision]} ${target.name}, as decided in Match.`
          : 'Records has no Match decision for this Part now, so nothing here can be confirmed.'}
      </Small>
      {rows.length > 0 && (
        <>
          <Heading>What approval can add</Heading>
          <List>
            {rows.map(({ row: fill, current }) => {
              const waits = current && waitsFor(fill, record.part_changes ?? [])
              const standing = current ? fillRound(fill, readValue(fill)) : null
              return (
                <Item key={fillKey(fill)}>
                  <span>{labelOf(fill, current)}</span>
                  {standing ? (
                    <>
                      <Pill tone={standing.tone}>{standing.pill}</Pill>
                      <StandingText
                        batchId={batch.id}
                        standing={standing}
                        archived={batch.archived}
                      />
                    </>
                  ) : (
                    <>
                      <Pill tone={current && fill.state === 'ready' ? 'ok' : 'warn'}>
                        {current ? STATES[fill.state] : 'No longer listed'}
                      </Pill>
                      {!batch.archived && <Small>{detailOf(fill, current, waits)}</Small>}
                    </>
                  )}
                  {confirmable(fill) && (
                    <ParameterFillEditor
                      batch={batch}
                      fill={fill}
                      save={save}
                      disabled={disabled}
                      gone={!current}
                      waits={waits}
                      again={standing?.again === true}
                      report={drafts.forSource(fillKey(fill))}
                      onGone={(pressed) => focusAfter(pressed, section.current)}
                    />
                  )}
                </Item>
              )
            })}
          </List>
        </>
      )}
    </Section>
  )
}

const Section = styled.section`
  display: grid;
  gap: ${space[3]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
`

const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`

const List = styled.ul`
  display: grid;
  gap: ${space[3]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Item = styled.li`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[3]};
`
