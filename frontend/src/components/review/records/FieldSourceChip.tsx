import type { CaptureSnapshotDto, RecordFieldDto, RecordOriginDto } from '@invimport/contracts'
import { SourceChip, UndeterminedValue } from '#/components/ui'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { STEP_LABELS } from '#/records/model'
import { valueWhy } from '#/records/outcome-words'
import { evidenceWords, knownSources } from '#/operator/value-evidence'

type StepOrigin = Extract<RecordOriginDto, { kind: 'step' }>

/** What an estimate does now: used, or waiting to be accepted; its outcome says when unconfirmed. */
function estimateWhy(step: string, used: string | undefined) {
  if (used === 'accepted') {
    return `${step}’s estimate, used as the quantity; replace it on the lot to change it.`
  }
  return used === 'provisional'
    ? `${step}’s estimate.`
    : `${step}’s estimate; accept or replace it on the lot.`
}

/** A step's value with no level, as a retained earlier proposal gives it, or an estimate. */
function attribution(
  origin: Extract<RecordOriginDto, { kind: 'step' | 'estimate' }>,
  blocks: boolean,
) {
  const step = STEP_LABELS[origin.step]
  if (origin.kind === 'estimate') {
    return {
      source: step,
      certainty: 'Estimated',
      tone: 'likely' as const,
      why: valueWhy(estimateWhy(step, origin.used), { ...origin, blocks }),
    }
  }
  const said = evidenceWords(origin)

  return {
    source: said.kind ? `${step} · ${said.kind}` : step,
    certainty: said.certainty ?? 'Proposed',
    tone: said.tone,
    why: valueWhy(
      origin.chosen_because ??
        (origin.used === 'accepted'
          ? `Used from the ${step} step.`
          : `Proposed by the ${step} step.`),
      { ...origin, blocks },
    ),
    evidence: otherValues(origin),
  }
}

/** The other values the step's sources gave, so the popover says where else a value appears. */
function otherValues(origin: StepOrigin) {
  if (!origin.alternatives?.length) {
    return undefined
  }
  const values = origin.alternatives.map((other) => {
    const kind = evidenceWords(other).kind

    return kind ? `${other.value} (${kind})` : other.value
  })

  return `Other sources say ${values.join(', ')}.`
}

type Props = {
  batch: CaptureSnapshotDto
  label: string
  field: RecordFieldDto
  /** Whether approval waits for the field's unconfirmed value. */
  blocks?: boolean
}

/**
 * Who set a record's field. An agent's value with a level shows its level and sources; a field
 * the agent could not determine shows why; the operator's own value shows "You".
 */
export function FieldSourceChip({ batch, label, field, blocks = false }: Props) {
  const value = field.value ?? '—'
  const origin = field.origin
  switch (origin.kind) {
    case 'operator':
      return (
        <SourceChip
          source="You"
          certainty="Your edit"
          tone="user"
          field={label}
          value={value}
          why="You set this value."
        />
      )
    case 'undetermined':
      return <UndeterminedValue field={label} why={origin.why} />
    case 'estimate':
    case 'step':
      if (origin.confidence && origin.sources) {
        return (
          <AgentValueChip
            known={knownSources(batch)}
            field={label}
            value={value}
            step={origin.step}
            confidence={origin.confidence}
            sources={origin.sources}
            why={valueWhy(
              origin.kind === 'estimate'
                ? estimateWhy(STEP_LABELS[origin.step], origin.used)
                : origin.chosen_because,
              { ...origin, blocks },
            )}
          />
        )
      }

      return <SourceChip {...attribution(origin, blocks)} field={label} value={value} />
  }
}
