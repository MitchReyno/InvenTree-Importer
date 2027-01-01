import { Fragment, type ReactNode } from 'react'
import styled from 'styled-components'
import type {
  AskingField,
  BatchRecordDto,
  CaptureSnapshotDto,
  FieldQuestionDto,
} from '@invimport/contracts'
import { Pill, UndeterminedValue } from '#/components/ui'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { OutcomeValue } from '#/components/operator/OutcomeValue'
import type { Save } from '#/components/review/records/draft'
import { FieldQuestion } from '#/components/review/records/FieldQuestion'
import { useIdentityQuestion } from '#/components/review/records/useIdentityQuestion'
import { useKeptFields } from '#/components/review/records/useKeptFields'
import type { KnownSources } from '#/operator/value-evidence'
import { STALE_REASON, type ExamineField, type ExamineRecord } from '#/processing/examine-fields'
import { askedBy, askedOf, lotOfRecords, outcomeOf } from '#/processing/examine-outcomes'
import { valueWhy } from '#/records/outcome-words'
import { startCategory } from '#/records/start-category'
import { color, space, type } from '#/theme/generated/tokens'

const GROUP: Record<ExamineRecord['kind'], string> = { identity: 'Identity', facts: 'Facts' }

const FACTS = ['quantity', 'packaging', 'date_code', 'condition'] as const
const FACT_LABELS = {
  quantity: 'Quantity',
  packaging: 'Packaging',
  date_code: 'Date code',
  condition: 'Condition',
}

const IDENTITY = ['mpn', 'manufacturer'] as const

const sentence = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}.`

type Listed = { key: string; label: string; field?: ExamineField; asks: readonly AskingField[] }

/** What the lot's questions and outcomes come from, and how an answer is saved. */
export type LotReview = {
  batch: CaptureSnapshotDto
  lotId: string
  /** The batch's records; absent until read, or where this setup has no records read. */
  records?: readonly BatchRecordDto[]
  questions?: readonly FieldQuestionDto[]
  save: Save
  /** Another unsaved draft would be lost by saving this one, or nothing may be saved. */
  lockedFor: (source: string) => boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

type Props = { known: KnownSources; records: ExamineRecord[]; review: LotReview }

/**
 * A lot's identity and facts from Examine, each value with its level, sources and outcome, and
 * each open question under its field, answered in place.
 */
export function LotFields({ known, records, review }: Props) {
  const { batch, lotId, questions = [], save, lockedFor, reportFor } = review
  const { kept, onKept } = useKeptFields()
  const lot = lotOfRecords(review.records, lotId)
  const own = questions.filter((question) => question.lot_id === lotId)
  const identityAsked = askedOf(lot, 'identity')
  const factsAsked = askedOf(lot, 'facts')
  const identity = useIdentityQuestion({
    batch,
    lotId,
    asked: identityAsked,
    questions: own,
    proposedCategoryId: lot && startCategory(lot.records, lot.record),
    save,
    disabled: lockedFor('question:identity'),
    report: reportFor('question:identity'),
    onKept,
  })

  /** The question under a field, or under the row a field without one gets while it is asked. */
  function question(asks: AskingField): ReactNode {
    if (asks === 'mpn' || asks === 'manufacturer') {
      return (
        <>
          {identity.line(asks)}
          {identity.under === asks && identity.form}
        </>
      )
    }
    const asked = factsAsked.find((item) => item.field === asks)
    return asked || kept.has(asks) ? (
      <FieldQuestion
        batch={batch}
        field={asks}
        asked={asked}
        question={asked && own.find((item) => item.field === asks)}
        disabled={lockedFor(`question:${asks}`)}
        report={reportFor(`question:${asks}`)}
        onKept={onKept}
      />
    ) : null
  }

  // A group stays while it has a question or an unsaved answer, though its record lists nothing.
  const groups = (['identity', 'facts'] as const).flatMap((kind): ExamineRecord[] => {
    const record = records.find((item) => item.kind === kind)
    if (record) {
      return [record]
    }
    const fields = kind === 'identity' ? IDENTITY : FACTS
    const asked = kind === 'identity' ? identityAsked : factsAsked
    const needed = asked.length > 0 || fields.some((field) => kept.has(field))
    return needed ? [{ kind, proposalId: '', fields: [] }] : []
  })

  return groups.map((record) => {
    const shown = new Set(record.fields.flatMap(askedBy))
    const asked = record.kind === 'identity' ? identityAsked : factsAsked
    // A question whose field this record doesn't list still shows, on a row of its own.
    const unlisted =
      record.kind === 'identity'
        ? IDENTITY.filter(
            (field) =>
              !shown.has(field) && (asked.some((item) => item.field === field) || kept.has(field)),
          )
        : []
    const extra =
      record.kind === 'facts'
        ? FACTS.filter(
            (field) =>
              !shown.has(field) && (asked.some((item) => item.field === field) || kept.has(field)),
          )
        : []
    // One list keyed by field, so a field that leaves the record keeps an answer being typed.
    const rows: Listed[] = [
      ...record.fields.map((field) => {
        const asks = askedBy(field)
        return { key: asks[0] ?? field.key, label: field.label, field, asks }
      }),
      ...extra.map((field) => ({ key: field, label: FACT_LABELS[field], asks: [field] })),
    ]
    const open = record.provisional || asked.length > 0

    return (
      <Group key={record.kind} role="group" aria-label={GROUP[record.kind]}>
        <Head>
          <span>{GROUP[record.kind]}</span>
          {record.stale && <Pill tone="warn">Stale</Pill>}
          {open && <Pill tone="neutral">Question open</Pill>}
        </Head>
        {record.stale && <Note>{sentence(STALE_REASON[record.stale])}</Note>}
        {record.provisional && !asked.length && <Note>A question about it is open.</Note>}
        <Fields $dim={record.stale !== undefined}>
          {rows.map(({ key, label, field, asks }) => (
            <Row key={key}>
              <dt>{label}</dt>
              <dd>
                {field ? (
                  <FieldValue known={known} field={field} outcome={outcomeOf(lot, record, field)} />
                ) : (
                  '—'
                )}
              </dd>
              <Under>
                {asks.map((item) => (
                  <Fragment key={item}>{question(item)}</Fragment>
                ))}
              </Under>
            </Row>
          ))}
        </Fields>
        {unlisted.map((field) => (
          <Fragment key={field}>{question(field)}</Fragment>
        ))}
      </Group>
    )
  })
}

function FieldValue({
  known,
  field,
  outcome,
}: {
  known: KnownSources
  field: ExamineField
  outcome: ReturnType<typeof outcomeOf>
}) {
  if (field.kind === 'undetermined') {
    return <UndeterminedValue field={field.label} why={field.why} />
  }

  return (
    <>
      <OutcomeValue used={outcome?.used} full>
        {field.value}
      </OutcomeValue>
      <AgentValueChip
        known={known}
        field={field.label}
        value={field.value}
        step="examine"
        confidence={field.confidence}
        sources={field.sources}
        why={outcome ? valueWhy(field.why, outcome) : field.why}
      />
    </>
  )
}

const Group = styled.div`
  display: grid;
  gap: ${space[2]};
  min-width: 0;
`

const Head = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  color: ${color.muted};
  font: ${type.label};
  text-transform: uppercase;
`

const Note = styled.p`
  margin: 0;
  color: ${color.muted};
  font: ${type.small};
`

const Fields = styled.dl<{ $dim: boolean }>`
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: ${space[2]} ${space[4]};
  margin: 0;
  opacity: ${({ $dim }) => ($dim ? 0.6 : 1)};
`

// The row is only for grouping: its term and value sit in the list's two columns.
const Row = styled.div`
  display: contents;

  dt {
    color: ${color.muted};
  }

  dd {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[3]};
    min-width: 0;
    margin: 0;
  }
`

const Under = styled.dd`
  && {
    display: grid;
    grid-column: 1 / -1;
  }
  &&:empty {
    display: none;
  }
`
