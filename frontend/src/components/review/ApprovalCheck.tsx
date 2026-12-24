import styled from 'styled-components'
import type { CaptureSnapshotDto, ManualIssueDto } from '@invimport/contracts'
import { Button, HoldIcon, Paragraph, Pill, media, onField, raisedOnField } from '#/components/ui'
import { draftIssueLinks, issueText, type IssueLink } from '#/changes/catalogue-issues'
import { issueFilter } from '#/changes/model'
import { batchHref } from '#/navigation/batch-route'
import { countsEach, reviewHash, settleHash } from '#/operator/review-model'
import { color, icon, radius, space, type, typeVar } from '#/theme/generated/tokens'

type Props = {
  batch: CaptureSnapshotDto
  issues: readonly ManualIssueDto[]
  /** Announced, above the page, when a command was refused for these. */
  refused?: boolean
}

/**
 * Where an issue is settled: a catalogue draft on its record, and on the Part it doesn't fit; an
 * agent's values on the lot's record, and its question or problem at that line on the lot; and
 * anything else on the lot.
 */
function actionsFor(batch: CaptureSnapshotDto, issue: ManualIssueDto): IssueLink[] {
  const onDraft = draftIssueLinks(batch, issue)
  if (onDraft.length) {
    return onDraft
  }
  const { code, lot_id: lotId } = issue
  if (!lotId) {
    return []
  }
  const record = batchHref(batch.id, {
    tab: 'review',
    view: 'records',
    recordType: 'stock_item',
    recordId: lotId,
  })
  switch (code) {
    case 'field_unanswered':
      return [{ label: 'Answer', href: record }]
    case 'value_unconfirmed':
      return [{ label: 'Review values', href: record }]
    case 'question_unanswered':
      return [{ label: 'Answer', href: settleHash(batch.id, lotId, 'question') }]
    case 'agent_problem_open':
      return [{ label: 'Resolve', href: settleHash(batch.id, lotId, 'problem') }]
    default:
      return [
        {
          label: 'Open lot',
          href: reviewHash(batch.id, { lotId, view: 'evidence', filter: issueFilter(code) }),
        },
      ]
  }
}

function byLot(issues: readonly ManualIssueDto[]) {
  const lots = new Map<string | null, ManualIssueDto[]>()
  for (const issue of issues) {
    lots.set(issue.lot_id, [...(lots.get(issue.lot_id) ?? []), issue])
  }
  return [...lots]
}

function heading(lots: number) {
  if (lots === 0) {
    return 'This batch can’t be approved yet'
  }
  return lots === 1 ? '1 lot can’t be approved yet' : `${lots} lots can’t be approved yet`
}

/** What stops lots being approved, by lot, each with where to settle it. */
export function ApprovalCheck({ batch, issues, refused = false }: Props) {
  const groups = byLot(issues)
  const lots = groups.filter(([lotId]) => lotId !== null).length

  return (
    <Check role={refused ? 'alert' : undefined}>
      <Title data-on-field={refused || undefined}>{heading(lots)}</Title>
      <Paragraph>Settle these in Review, then prepare again.</Paragraph>
      <Card>
        {groups.map(([lotId, found]) => {
          const label = lotId
            ? (batch.lots.find((lot) => lot.id === lotId)?.label ?? 'A retired lot')
            : 'Batch'
          return (
            <section key={lotId ?? 'batch'} aria-label={label}>
              <LotHead>
                <strong>{label}</strong>
                <Pill tone="warn">
                  {countsEach(found) ? `${found.length} to settle` : 'To settle'}
                </Pill>
              </LotHead>
              <List>
                {found.map((issue, index) => {
                  const actions = actionsFor(batch, issue)
                  return (
                    <li key={index}>
                      <IssueMark code={issue.code} />
                      <Message>{issueText(batch, issue)}</Message>
                      {actions.length > 0 && (
                        <Actions>
                          {actions.map(({ label, href }) => (
                            <Button key={label} as="a" size="sm" href={href}>
                              {label}
                            </Button>
                          ))}
                        </Actions>
                      )}
                    </li>
                  )
                })}
              </List>
            </section>
          )
        })}
      </Card>
    </Check>
  )
}

function IssueMark({ code }: { code: string }) {
  switch (code) {
    case 'field_unanswered':
    case 'question_unanswered':
    case 'agent_problem_open':
      return (
        <Mark data-mark="hold" aria-hidden="true">
          <HoldIcon />
        </Mark>
      )
    case 'value_unconfirmed':
      return (
        <Mark data-mark="unconfirmed" aria-hidden="true">
          ?
        </Mark>
      )
    default:
      return (
        <Mark data-mark="other" aria-hidden="true">
          !
        </Mark>
      )
  }
}

const Check = styled.div`
  display: grid;
  gap: ${space[3]};
`

const Title = styled.h3`
  margin: 0;
  ${type.h3}
  &[data-on-field] {
    ${onField}
  }
`

const Card = styled.div`
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
  section + section {
    border-top: 1px solid ${color.line};
  }
`

const LotHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  padding: ${space[4]} ${space[6]};
  background: ${color.surface2};
`

const List = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: ${space[4]};
    padding: ${space[4]} ${space[6]};
    border-top: 1px solid ${color.line};
    ${media.compact} {
      grid-template-columns: auto minmax(0, 1fr);
      > :nth-child(3) {
        grid-column: 2;
        justify-self: start;
      }
    }
  }
`

const Actions = styled.span`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`

const Message = styled.span`
  overflow-wrap: anywhere;
`

const Mark = styled.span`
  display: grid;
  place-items: center;
  width: ${icon.md};
  height: ${icon.md};
  border: 1px solid transparent;
  border-radius: ${radius.round};
  font-size: ${typeVar.pill.size};
  font-weight: ${typeVar.pill.weight};
  svg {
    width: 11px;
    height: 11px;
  }
  &[data-mark='hold'] {
    background: ${color.hold};
    color: ${color.onHold};
  }
  &[data-mark='unconfirmed'] {
    border: 1px dashed ${color.lineStrong};
    color: ${color.muted};
  }
  &[data-mark='other'] {
    background: ${color.badWeak};
    color: ${color.bad};
  }
`
