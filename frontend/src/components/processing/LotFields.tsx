import styled from 'styled-components'
import { Pill, UndeterminedValue } from '#/components/ui'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import type { KnownSources } from '#/operator/value-evidence'
import { STALE_REASON, type ExamineRecord } from '#/processing/examine-fields'
import { color, space, type } from '#/theme/generated/tokens'

const GROUP: Record<ExamineRecord['kind'], string> = { identity: 'Identity', facts: 'Facts' }

const sentence = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}.`

/** A lot's identity and facts from Examine, each value with its level and sources. */
export function LotFields({ known, records }: { known: KnownSources; records: ExamineRecord[] }) {
  return records.map((record) => (
    <Group key={record.kind} role="group" aria-label={GROUP[record.kind]}>
      <Head>
        <span>{GROUP[record.kind]}</span>
        {record.stale && <Pill tone="warn">Stale</Pill>}
        {record.provisional && <Pill tone="neutral">Provisional</Pill>}
      </Head>
      {record.stale && <Note>{sentence(STALE_REASON[record.stale])}</Note>}
      {record.provisional && <Note>A question about it is open.</Note>}
      <Fields $dim={record.stale !== undefined}>
        {record.fields.map((field) => (
          <Row key={field.key}>
            <dt>{field.label}</dt>
            {field.kind === 'undetermined' ? (
              <dd>
                <UndeterminedValue field={field.label} why={field.why} />
              </dd>
            ) : (
              <dd>
                <span>{field.value}</span>
                <AgentValueChip
                  known={known}
                  field={field.label}
                  value={field.value}
                  step="examine"
                  confidence={field.confidence}
                  sources={field.sources}
                  why={field.why}
                />
              </dd>
            )}
          </Row>
        ))}
      </Fields>
    </Group>
  ))
}

const Group = styled.div`
  display: grid;
  gap: ${space[2]};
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
  grid-template-columns: max-content 1fr;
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
    margin: 0;
  }
`
