import type { RecordAsk } from '#/processing/agent-requests'
import styled from 'styled-components'
import {
  isPlaceholderSku,
  shownSku,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { OutcomeValue } from '#/components/operator/OutcomeValue'
import { DataTable, Small, type DataColumn } from '#/components/ui'
import { knownSources } from '#/operator/value-evidence'
import { batchHref } from '#/navigation/batch-route'
import { fieldRows, partRecordOf, type FieldRow } from '#/records/field-rows'
import { MADE_UP } from '#/records/bought-as'
import { STEP_LABELS } from '#/records/model'
import { valueWhy } from '#/records/outcome-words'
import { space } from '#/theme/generated/tokens'
import { AskControl } from './AskControl'
import { categoryCheckText } from '#/records/category-check'
import type { Save } from './draft'
import { FieldQuestion } from './FieldQuestion'
import { FieldSourceChip } from './FieldSourceChip'
import { useIdentityQuestion } from './useIdentityQuestion'
import { useKeptFields } from './useKeptFields'

const COLUMNS: DataColumn[] = [
  { id: 'field', header: 'Field', nowrap: true },
  { id: 'value', header: 'Value' },
  { id: 'source', header: 'Source' },
]

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  /** Every record in the batch: a lot's MPN and manufacturer are confirmed on its Part's. */
  records?: readonly BatchRecordDto[]
  /** The lots' field questions as Processing serves them; absent until read. */
  questions?: readonly FieldQuestionDto[]
  /** The category Research proposes for the lot's new Part, which prefills its start. */
  proposedCategoryId?: string
  ask?: (step: string) => RecordAsk | undefined
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

/** A record's fields: each value by its outcome, who set it, and its open question under it. */
export function RecordFields({
  batch,
  record,
  records = [],
  questions = [],
  proposedCategoryId,
  ask,
  save,
  disabled,
  reportFor,
}: Props) {
  const { kept, onKept } = useKeptFields()
  const own = questions.filter((question) => record.lot_ids.includes(question.lot_id))
  const identity = useIdentityQuestion({
    batch,
    lotId: record.lot_ids[0],
    asked: record.asked ?? [],
    questions: own,
    proposedCategoryId,
    save,
    disabled,
    report: reportFor('question:identity'),
    onKept,
    compact: true,
  })

  const rows = fieldRows(record, kept)
  // Answering the question confirms both, so the link is for an identity nobody is asked about.
  const identityAsked = record.asked?.some(
    ({ field }) => field === 'mpn' || field === 'manufacturer',
  )
  const partRecord = partRecordOf(record, records)
  const part =
    partRecord &&
    batchHref(batch.id, {
      tab: 'review',
      view: 'records',
      recordType: 'part',
      recordId: partRecord.key.slice(partRecord.key.indexOf(':') + 1),
    })
  if (!rows.length) {
    return null
  }

  function below(row: FieldRow) {
    if (isMadeUp(row)) {
      return <Small>{MADE_UP}</Small>
    }
    if (!row.asks) {
      return undefined
    }
    if (row.asks === 'mpn' || row.asks === 'manufacturer') {
      return (
        <Under>
          {identity.line(row.asks)}
          {row.waiting?.blocks && !identityAsked && part && (
            <Small>
              <a href={part}>Confirm it on the lot’s Part</a>
            </Small>
          )}
          {identity.under === row.asks && identity.form}
        </Under>
      )
    }
    if (!row.asked && !kept.has(row.asks)) {
      return undefined
    }
    const field = row.asks
    return (
      <FieldQuestion
        batch={batch}
        field={field}
        asked={row.asked}
        question={row.asked && own.find((question) => question.field === field)}
        disabled={disabled}
        report={reportFor(`question:${field}`)}
        onKept={onKept}
        compact
      />
    )
  }

  return (
    <DataTable
      caption={`${record.label}: saved values and who set them`}
      columns={COLUMNS}
      rows={rows.map((row) => ({
        id: row.id,
        label: row.label,
        name: `${row.label} as saved`,
        cells: {
          field: { value: row.label },
          value: valueCell(row),
          source: {
            value: '',
            content: (
              <Source batch={batch} record={record} row={row} ask={ask} reportFor={reportFor} />
            ),
          },
        },
        below: below(row),
      }))}
    />
  )
}

const isMadeUp = ({ field }: FieldRow) =>
  field?.name === 'sku' && field.value !== null && isPlaceholderSku(field.value)

function valueCell({ field, waiting }: FieldRow) {
  if (waiting) {
    return {
      value: waiting.value,
      content: (
        <OutcomeValue used={waiting.used} full>
          {waiting.value}
        </OutcomeValue>
      ),
    }
  }
  const own = field?.value ?? '—'
  const value = field?.name === 'sku' ? shownSku(own) : own
  const used = field && 'used' in field.origin ? field.origin.used : undefined
  if (used !== 'provisional') {
    return { value }
  }
  return {
    value,
    content: (
      <OutcomeValue used={used} full>
        {value}
      </OutcomeValue>
    ),
  }
}

function Source({
  batch,
  record,
  row: { field, waiting, label },
  ask,
  reportFor,
}: Pick<Props, 'batch' | 'record' | 'ask' | 'reportFor'> & { row: FieldRow }) {
  if (waiting) {
    const { value, step, confidence, sources } = waiting
    return confidence && sources ? (
      <AgentValueChip
        known={knownSources(batch)}
        field={label}
        value={value}
        step={step}
        confidence={confidence}
        sources={sources}
        why={valueWhy(waiting.stated_reason, waiting)}
      />
    ) : (
      <Small>From {STEP_LABELS[step] ?? step}</Small>
    )
  }
  if (!field) {
    return null
  }

  const step = field.origin.kind === 'step' ? field.origin.step : undefined
  const recordAsk = step && ask?.(step)
  return (
    <Stack>
      <FieldSourceChip batch={batch} label={label} field={field} />
      {step && recordAsk && (
        <AskControl
          step={STEP_LABELS[step]}
          value={field.value}
          prefill={`Please check the ${label.toLowerCase()} of ${record.label}.`}
          ask={recordAsk}
          storeKey={`${batch.id}:ask:${record.key}:${field.name}`}
          report={reportFor(`ask:${field.name}`)}
        />
      )}
      {(record.unsupported ?? [])
        .filter((item) => item.field === field.name && item.field !== 'description')
        .map((item, index) => (
          <Small key={index}>
            Proposed {item.value}: {item.why}
            {item.nearest && ` Instead: ${item.nearest}`}
            {item.category_check && ` ${categoryCheckText(item.category_check) ?? ''}`}
            {item.reason && ` Proposed because: ${item.reason}`}
          </Small>
        ))}
    </Stack>
  )
}

const Under = styled.div`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  padding-bottom: ${space[3]};
  &:not(:has(> :not([hidden]))) {
    padding-bottom: 0;
  }
`

const Stack = styled.div`
  display: grid;
  gap: ${space[2]};
  justify-items: start;
`
