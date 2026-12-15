import styled from 'styled-components'

import type {
  BatchRecordDto,
  CaptureSnapshotDto,
  RecordConfirmChangeDto,
  RecordProposedValueDto,
} from '@invimport/contracts'

import { Button, Pill, Small, SourceChip } from '#/components/ui'
import { evidenceWords } from '#/operator/value-evidence'
import { STEP_LABELS } from '#/records/model'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'

import { SaveRow, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  save: Save
  disabled: boolean
}

const stepLabel = (step: string) => STEP_LABELS[step] ?? step

/** Every source of a value, in words: one step, or the several its value combines. */
function sources(value: RecordProposedValueDto) {
  return (value.steps ?? [value.step]).map(stepLabel).join(' + ')
}

/** Who proposed a value and from what, in words. */
function proposedBy(value: RecordProposedValueDto) {
  const step = sources(value)
  const kind = evidenceWords(value).kind
  const via = value.via === 'match' ? ', as Match merged it' : ''

  return kind ? `${step} · ${kind}${via}` : `${step}${via}`
}

/** One proposed value with its source and what confirming it does. */
function ProposedValue({
  value,
  disabled,
  busy,
  onConfirm,
}: {
  value: RecordProposedValueDto
  disabled: boolean
  busy: boolean
  onConfirm: (change: RecordConfirmChangeDto) => void
}) {
  const source = proposedBy(value)
  const said = evidenceWords(value)
  const confirm = value.confirm

  return (
    <Item aria-label={`${value.label}: ${value.value}`}>
      <Line>
        <Name>{value.label}</Name>
        <Value>{value.value}</Value>
        {value.state === 'suggestion' ? (
          <Pill tone="warn" glyph="≈">
            Suggestion
          </Pill>
        ) : (
          <Pill tone="info">Proposed</Pill>
        )}
      </Line>
      <SourceChip
        source={source}
        certainty={said.certainty ?? 'Proposed'}
        tone={said.tone}
        field={value.label}
        value={value.value}
        why={
          value.step === 'context' || value.steps
            ? `Proposed from ${sources(value)}; it is not saved until you confirm it.`
            : `Proposed by the ${stepLabel(value.step)} step; it is not saved until you confirm it.`
        }
      />
      {value.original && <Small>Mapped from “{value.original}”.</Small>}
      {value.state === 'suggestion' && (
        <Small>Your value stays until you confirm this one instead.</Small>
      )}
      {value.identity_correction && (
        <Small>
          This differs from the identity Match searched with. Confirming it corrects the lot’s
          identity and searches InvenTree again.
        </Small>
      )}
      {confirm ? (
        <Actions>
          <Button
            size="sm"
            variant={value.state === 'suggestion' ? 'ghost' : 'secondary'}
            disabled={disabled || busy}
            onClick={() => onConfirm(confirm)}
          >
            {value.state === 'suggestion' ? `Use this ${value.label.toLowerCase()}` : 'Confirm'}
          </Button>
        </Actions>
      ) : (
        value.blocked && <Small>{value.blocked}</Small>
      )}
    </Item>
  )
}

/**
 * The values the agents proposed for a record, each with its stage and source, until the
 * operator confirms them. Confirming sends the operator's own capture edit; a refused save keeps
 * the proposal and offers to load current values.
 */
export function ProposedValues({ batch, record, save, disabled }: Props) {
  const values = record.proposed_values ?? []
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const confirmAll = record.confirm_all
  if (!values.length && !confirmAll) {
    return null
  }

  function confirm(change: RecordConfirmChangeDto) {
    void send(change)
  }

  const proposedCount = values.filter((value) => value.state === 'proposed').length
  return (
    <Section aria-label="Proposed values">
      <Heading>Proposed values</Heading>
      <Small>
        The agents proposed these. Nothing is saved until you confirm it, and your own values stay
        as they are.
      </Small>
      <List>
        {values.map((value) => (
          <ProposedValue
            key={`${value.field}:${value.template_pk ?? ''}:${value.value}`}
            value={value}
            disabled={disabled}
            busy={busy}
            onConfirm={confirm}
          />
        ))}
      </List>
      {confirmAll ? (
        <SaveRow
          label={proposedCount > 1 ? `Confirm all ${proposedCount}` : 'Confirm all'}
          disabled={disabled}
          busy={busy}
          problem={problem}
          retry={retry}
          onSave={() => confirm(confirmAll)}
        />
      ) : (
        (problem || retry) && (
          <SaveRow
            label="Confirm"
            disabled
            busy={busy}
            problem={problem}
            retry={retry}
            onSave={() => undefined}
          />
        )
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

const List = styled.ul`
  display: grid;
  gap: ${space[4]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Item = styled.li`
  display: grid;
  gap: ${space[2]};
  justify-items: start;
`

const Line = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[3]};
`

const Name = styled.span`
  font-weight: ${typeVar.bodyStrong.weight};
`

const Value = styled.span`
  overflow-wrap: anywhere;
`

const Actions = styled.div`
  display: flex;
  gap: ${space[3]};
`
