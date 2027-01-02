import styled from 'styled-components'
import {
  addAllTags,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type RecordConfirmChangeDto,
  type RecordProposedValueDto,
} from '@invimport/contracts'
import { Button, Pill, SourceChip, Small } from '#/components/ui'
import { OutcomeValue } from '#/components/operator/OutcomeValue'
import { tagCheckText, tagsMoved } from '#/records/suggested-tags'
import { outcomeWords, valueWhy } from '#/records/outcome-words'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { STEP_LABELS } from '#/records/model'
import { evidenceWords, knownSources, type KnownSources } from '#/operator/value-evidence'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'
import { SaveRow, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  save: Save<RecordConfirmChangeDto>
  disabled: boolean
}

const stepLabel = (step: string) => STEP_LABELS[step] ?? step

type Use = NonNullable<RecordProposedValueDto['used']>

/** How an agent's value is used until the operator decides it. */
const USE_PILLS: Record<Exclude<Use, 'provisional'>, string> = {
  held: 'Held for an answer',
  shown: 'Not imported',
}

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

function confirmLabel(value: RecordProposedValueDto) {
  if (value.field === 'tag') {
    return 'Add this tag'
  }
  return value.state === 'suggestion' ? `Use this ${value.label.toLowerCase()}` : 'Confirm'
}

/** One proposed value with its source and what confirming it does. */
function ProposedValue({
  known,
  value,
  disabled,
  busy,
  onConfirm,
}: {
  known: KnownSources
  value: RecordProposedValueDto
  disabled: boolean
  busy: boolean
  onConfirm: (change: RecordConfirmChangeDto) => void
}) {
  const source = proposedBy(value)
  const said = evidenceWords(value)
  const confirm = value.confirm
  const outcome = outcomeWords(value)
  const tagCheck = tagCheckText(value.tag_check)

  return (
    <Item aria-label={`${value.label}: ${value.value}`}>
      <Line>
        <Name>{value.label}</Name>
        <Value>
          <OutcomeValue used={value.used} full>
            {value.value}
          </OutcomeValue>
        </Value>
        {value.state === 'suggestion' ? (
          <Pill tone="warn" glyph="≈">
            Suggestion
          </Pill>
        ) : value.used ? (
          value.used !== 'provisional' && <Pill tone="neutral">{USE_PILLS[value.used]}</Pill>
        ) : (
          <Pill tone="info">Proposed</Pill>
        )}
      </Line>
      {value.confidence && value.sources ? (
        <Said>
          <AgentValueChip
            known={known}
            field={value.label}
            value={value.value}
            step={value.step}
            confidence={value.confidence}
            sources={value.sources}
            why={valueWhy(value.stated_reason, value)}
          />
          <Small>From {source}</Small>
        </Said>
      ) : (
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
      )}
      {value.manufacturer && (
        <Said aria-label={`Manufacturer: ${value.manufacturer.value}`}>
          <Small>
            Manufacturer{' '}
            <OutcomeValue used={value.manufacturer.used}>{value.manufacturer.value}</OutcomeValue>
          </Small>
          {value.manufacturer.confidence && value.manufacturer.sources && (
            <AgentValueChip
              known={known}
              field="Manufacturer"
              value={value.manufacturer.value}
              step={value.manufacturer.step}
              confidence={value.manufacturer.confidence}
              sources={value.manufacturer.sources}
              why={valueWhy(value.manufacturer.stated_reason, value.manufacturer)}
            />
          )}
        </Said>
      )}
      {outcome && <Small>{outcome}</Small>}
      {value.original && <Small>Mapped from “{value.original}”.</Small>}
      {value.state === 'suggestion' && value.field !== 'tag' && (
        <Small>Your value stays until you confirm this one instead.</Small>
      )}
      {tagCheck && <Small role="note">{tagCheck}</Small>}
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
            {confirmLabel(value)}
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
  const { send, problem, busy, retry } = useRecordSave<RecordConfirmChangeDto>(batch, save)
  const confirmAll = record.confirm_all
  if (!values.length && !confirmAll) {
    return null
  }

  function confirm(change: RecordConfirmChangeDto) {
    // TODO(#1872): a saved value's button goes, and with it the retry of a send whose reply was lost.
    void send(change, { confirms_proposed: true })
  }

  const known = knownSources(batch)
  const allTags = addAllTags(values)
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
            known={known}
            key={`${value.field}:${value.template_pk ?? ''}:${value.value}`}
            value={value}
            disabled={disabled || tagsMoved(batch, value)}
            busy={busy}
            onConfirm={confirm}
          />
        ))}
      </List>
      {allTags && (
        <Actions>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || busy || values.some((value) => tagsMoved(batch, value))}
            onClick={() => confirm(allTags.change)}
          >
            {`Add all ${allTags.count} tags`}
          </Button>
        </Actions>
      )}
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

const Said = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`

const Actions = styled.div`
  display: flex;
  gap: ${space[3]};
`
