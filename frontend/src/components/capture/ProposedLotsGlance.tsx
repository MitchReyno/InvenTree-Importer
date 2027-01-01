import type { LeadState } from '#/processing/session-status'
import styled from 'styled-components'
import { batchHref } from '#/navigation/batch-route'
import { GLANCE_THUMB, type ProposedLot, type ProposedLotState } from '#/processing/proposed-lots'
import { tileFit } from '#/media/photo-frame'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'
import {
  AiMark,
  Button,
  Skeleton,
  Spinner,
  Count,
  Pill,
  PhotoStage,
  type PillTone,
  linkTouchArea,
  raisedOnField,
  onWholeWindow,
  media,
} from '#/components/ui'

const STATE: Record<ProposedLotState, { tone: PillTone; word: string }> = {
  approved: { tone: 'ok', word: 'Approved' },
  ready: { tone: 'ok', word: 'Ready' },
  to_review: { tone: 'neutral', word: 'To review' },
  changed: { tone: 'warn', word: 'Changed' },
  blocked: { tone: 'bad', word: 'Blocked' },
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function meta(lot: ProposedLot) {
  const parts = []
  // Crops cover pixel regions only; the count includes document lines too.
  const observations = lot.observations ?? lot.crops?.length ?? 0
  if (observations) {
    parts.push(plural(observations, 'observation'))
  }
  if (lot.suggestions) {
    parts.push(plural(lot.suggestions, 'suggestion'))
  }
  return parts.join(' · ')
}

/**
 * A read-only look at the lots; they are edited in Review. Lots the Examine lead session forms
 * appear here as it works, with their first crop and its latest status line.
 */
export function ProposedLotsGlance({
  batchId,
  lots,
  leadStatus,
  leadRunning = false,
  leadState = 'current',
  statusCurrent = true,
  limit,
}: {
  batchId: string
  lots: ProposedLot[]
  leadStatus?: string
  /** The lead session is still forming lots. */
  leadRunning?: boolean
  /** Whether the lead's running state is known: Sorting and Finding… show only when current. */
  leadState?: LeadState
  /** The lead's and lots' status lines come from a read after the latest hint about them. */
  statusCurrent?: boolean
  /** Shows only the first lots, with a link to all of them in Review. */
  limit?: number
}) {
  const shown = limit === undefined ? lots : lots.slice(0, limit)
  return (
    <Glance aria-label={`Proposed lots, ${lots.length}`}>
      <Head>
        <Title>
          <AiMark>Proposed lots</AiMark> <Count value={lots.length} />
          {leadRunning && (
            <SortingPill>
              <Pill status="running">Sorting</Pill>
            </SortingPill>
          )}
          {leadState !== 'current' && (
            <SortingPill>
              <Pill tone="neutral">
                {leadState === 'updating' ? 'Updating…' : 'Status unavailable'}
              </Pill>
            </SortingPill>
          )}
        </Title>
        {leadStatus && (
          <Lead role="status" aria-busy={!statusCurrent}>
            {/* A stopped session's last line stays as text; only running work spins. */}
            {leadRunning && <Spinner />}
            Examine · {leadStatus}
            {!statusCurrent && ' · Updating…'}
          </Lead>
        )}
      </Head>
      {lots.length === 0 && !leadRunning && leadState === 'current' ? (
        <Empty>No lots yet. Processing proposes them from the evidence.</Empty>
      ) : (
        <List>
          {shown.map((lot) => {
            const detail = meta(lot)
            return (
              <Row key={lot.id} aria-label={lot.label}>
                <Thumb>
                  {lot.crops?.[0] ? (
                    <PhotoStage
                      image={lot.crops[0]}
                      alt={lot.label}
                      fit={tileFit(lot.crops[0], GLANCE_THUMB)}
                      fallback={<span aria-hidden="true">▧</span>}
                    />
                  ) : (
                    <span aria-hidden="true">▧</span>
                  )}
                </Thumb>
                <Body>
                  <LotLink href={lot.href}>{lot.label}</LotLink>
                  {detail && <Small>{detail}</Small>}
                  {lot.status && (
                    <Small aria-busy={!statusCurrent}>
                      {lot.status}
                      {!statusCurrent && ' · Updating…'}
                    </Small>
                  )}
                </Body>
                <Pills>
                  {lot.origin === 'agent' &&
                    (lot.edited ? (
                      <Pill tone="neutral">Edited</Pill>
                    ) : (
                      <Pill status="new">New</Pill>
                    ))}
                  <Pill tone={STATE[lot.state].tone}>{STATE[lot.state].word}</Pill>
                </Pills>
              </Row>
            )
          })}
          {leadRunning && (
            <Row aria-hidden="true">
              <Skeleton width={`${GLANCE_THUMB.width}px`} height={`${GLANCE_THUMB.height}px`} />
              <Body>
                <Skeleton width="70%" height="10px" />
              </Body>
              <Small>Finding…</Small>
            </Row>
          )}
        </List>
      )}
      {limit !== undefined && lots.length > limit && (
        <More>
          <a href={batchHref(batchId, { tab: 'review', view: 'lots' })}>
            See all {lots.length} lots
          </a>
        </More>
      )}
      <Footer>
        <Button as="a" size="sm" href={batchHref(batchId, { tab: 'review', view: 'map' })}>
          See the map in Review
        </Button>
      </Footer>
    </Glance>
  )
}

const Glance = styled.section`
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  min-width: 0;
  ${raisedOnField}

  /* On a phone the glance sits inside the Evidence card, which is already raised. */
  ${onWholeWindow} & {
    ${media.compact} {
      box-shadow: none;
    }
  }
`

const Head = styled.div`
  display: grid;
  gap: ${space[3]};
  padding: ${space[7]} ${space[8]};
`

const Title = styled.h2`
  display: flex;
  align-items: center;
  gap: ${space[4]};
  margin: 0;
  ${type.h2}
`

const SortingPill = styled.span`
  margin-left: auto;
`

const More = styled.p`
  margin: 0;
  padding: ${space[5]} ${space[8]};
  border-top: 1px solid ${color.line};
  ${type.small}
  a {
    color: ${color.accent};
    ${linkTouchArea}
  }
`

const Lead = styled.p`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  margin: 0;
  ${type.small}
  color: ${color.muted};
  span:first-child {
    color: ${color.accent};
  }
`

const List = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
`

// The lot's link covers its row, so the whole row is one target.
const Row = styled.li`
  position: relative;
  display: grid;
  grid-template-columns: ${GLANCE_THUMB.width}px minmax(0, 1fr) auto;
  gap: ${space[5]};
  align-items: center;
  padding: ${space[5]} ${space[8]};
  border-top: 1px solid ${color.line};
`

const Thumb = styled.span`
  display: grid;
  place-items: center;
  width: ${GLANCE_THUMB.width}px;
  height: ${GLANCE_THUMB.height}px;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.thumb};
  background: ${color.photoStage};
  color: ${color.photoFg};
`

const Body = styled.div`
  display: grid;
  min-width: 0;
`

const LotLink = styled.a`
  overflow: hidden;
  color: ${color.fg};
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.bodyStrong.weight};
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
  touch-action: manipulation;
  &::after {
    content: '';
    position: absolute;
    inset: 0;
  }
  &:hover {
    text-decoration: underline;
  }
`

const Pills = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${space[2]};
`

const Small = styled.span`
  ${type.small}
  color: ${color.muted};
  overflow-wrap: anywhere;
`

const Empty = styled.p`
  margin: 0;
  padding: ${space[5]} ${space[8]};
  border-top: 1px solid ${color.line};
  color: ${color.muted};
`

const Footer = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  padding: ${space[7]} ${space[8]};
  border-top: 1px solid ${color.line};
  border-radius: 0 0 ${radius.card} ${radius.card};
  background: ${color.surface2};
  ${type.small}
`
