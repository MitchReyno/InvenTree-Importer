import styled from 'styled-components'

import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'

import { Pill, Small } from '#/components/ui'
import { color, radius, space, type } from '#/theme/generated/tokens'

import type { Save } from './draft'
import { ParameterFillEditor } from './ParameterFillEditor'

type Fill = NonNullable<BatchRecordDto['fills']>[number]
type ParameterFill = Fill & { lot_id: string; part_pk: string; template_pk: string }

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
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

const DECISIONS: Record<NonNullable<BatchRecordDto['match_target']>['decision'], string> = {
  add_stock: 'Add stock to',
  fill_gaps: 'Fill what’s missing on',
}

const STATES: Record<NonNullable<BatchRecordDto['fills']>[number]['state'], string> = {
  ready: 'One approval applies it',
  confirmed_unavailable: 'Confirmed; not applicable here yet',
  needs_confirmation: 'Waits for you',
  needs_file: 'Needs a file',
  needs_recheck: 'Check parameter',
}

/**
 * The existing Part a `/7` lot's Match decision targets, and what one approval can add to it: a
 * confirmed Part image, or under fill what's missing a confirmed datasheet or key parameter. On a
 * deployment that can't apply them, a confirmed one says so rather than promising approval does.
 */
export function ExistingPartFills({ batch, record, save, disabled, reportFor }: Props) {
  const target = record.match_target
  if (!target) {
    return null
  }
  const fills = record.fills ?? []
  // Each fill lot confirms its own key parameters, so with several the row names its lot.
  const fillLots = new Set(fills.flatMap((fill) => (fill.lot_id ? [fill.lot_id] : [])))

  const labelOf = (fill: Fill) => {
    const lot = fill.lot_id ? batch.lots.find((item) => item.id === fill.lot_id) : undefined
    return fillLots.size > 1 && lot ? `${fill.label} · ${lot.label}` : fill.label
  }

  return (
    <Section aria-label="Match decision">
      <Small>
        {DECISIONS[target.decision]} {target.name}, as decided in Match.
      </Small>
      {fills.length > 0 && (
        <>
          <Heading>What approval can add</Heading>
          <List>
            {fills.map((fill) => (
              <Item key={`${fill.kind}:${fill.lot_id ?? ''}:${fill.template_pk ?? fill.label}`}>
                <span>{labelOf(fill)}</span>
                <Pill tone={fill.state === 'ready' ? 'ok' : 'warn'}>{STATES[fill.state]}</Pill>
                <Small>{fill.detail}</Small>
                {confirmable(fill) && (
                  <ParameterFillEditor
                    batch={batch}
                    fill={fill}
                    save={save}
                    disabled={disabled}
                    report={reportFor(`fill:${fill.lot_id}:${fill.template_pk}`)}
                  />
                )}
              </Item>
            ))}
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
