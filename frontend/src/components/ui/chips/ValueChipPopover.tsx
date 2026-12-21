import type { ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'
import { Button } from '#/components/ui/inputs/Button'
import { ConfidenceMark, type ConfidenceLevel } from './ConfidenceMark'
import { Small } from '#/components/ui/foundations/primitives'
import type { SourcesCount } from './ValueChip'

/** What a value chip's details show beyond its level and the number of its sources. */
export type ValueDetails = {
  /** The field the value belongs to, such as "Resistance". */
  field: string
  value: string
  /** One sentence on why the agent is as sure as it is. */
  why?: ReactNode
  /** Each source, by kind. */
  sourceList?: ReactNode
  /** Each different value in conflict, once, with every step that gave it and its sources. */
  conflicts?: ReactNode
  /** Opens the evidence; without it there is no Open evidence action. */
  onOpen?: () => void
  /** Edits the value; without it there is no Edit value action. */
  onEdit?: () => void
}

type Props = ValueDetails & {
  confidence: ConfidenceLevel
  sources: SourcesCount
  /** Closes the popover before an action runs. */
  close: () => void
}

/** A value chip's details: field and value, the level and why, then its sources or the warning. */
export function ValueChipPopover({
  field,
  value,
  why,
  sourceList,
  conflicts,
  onOpen,
  onEdit,
  confidence,
  sources,
  close,
}: Props) {
  const hasActions = onOpen !== undefined || onEdit !== undefined

  function run(action: () => void) {
    close()
    action()
  }

  return (
    <>
      <Head>
        <Heading>
          {field} · {value}
        </Heading>
        <ConfidenceMark level={confidence} suffix=" confidence" />
        {why && <Small>{why}</Small>}
      </Head>
      <Body>
        <SourcesPart sources={sources} sourceList={sourceList} conflicts={conflicts} />
      </Body>
      {hasActions && (
        <Actions>
          {onOpen && (
            <Button size="sm" onClick={() => run(onOpen)}>
              Open evidence
            </Button>
          )}
          {onEdit && (
            <Button size="sm" variant="ghost" onClick={() => run(onEdit)}>
              Edit value
            </Button>
          )}
        </Actions>
      )}
    </>
  )
}

function SourcesPart({
  sources,
  sourceList,
  conflicts,
}: Pick<Props, 'sources' | 'sourceList' | 'conflicts'>) {
  if (sources.conflicting > 0) {
    return (
      <>
        <Warning $tone="bad">
          <b aria-hidden="true">×</b>
          <span>
            <strong>Sources conflict.</strong> {sources.conflicting} different values. Each is
            listed once, with every step that gave it.
          </span>
        </Warning>
        {conflicts}
      </>
    )
  }
  if (sources.count === 0) {
    return (
      <Warning $tone="warn">
        <b aria-hidden="true">!</b>
        <span>
          <strong>No sources.</strong> The agent gave this value without pointing at a photo,
          document or note. Check it against the evidence.
        </span>
      </Warning>
    )
  }

  return (
    <>
      <Label>{sources.count === 1 ? '1 source' : `${sources.count} sources`}</Label>
      {sourceList}
    </>
  )
}

const Head = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[3]};
  padding: ${space[5]} ${space[6]};
  ${type.small}
`

const Heading = styled.b`
  ${type.bodyStrong}
  overflow-wrap: anywhere;
`

const Body = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[3]};
  padding: ${space[5]} ${space[6]};
  border-top: 1px solid ${color.line};
  ${type.small}
`

const Label = styled.span`
  ${type.label}
  color: ${color.muted};
`

const Warning = styled.div<{ $tone: 'warn' | 'bad' }>`
  display: flex;
  align-items: flex-start;
  gap: ${space[3]};
  padding: ${space[3]} ${space[4]};
  border-radius: ${radius.sm};
  background: ${({ $tone }) => ($tone === 'warn' ? color.warnWeak : color.badWeak)};
  color: ${color.fg};
  > b {
    display: grid;
    flex: none;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: ${radius.round};
    background: ${({ $tone }) => ($tone === 'warn' ? color.warn : color.bad)};
    color: ${color.surface};
    font-size: ${typeVar.label.size};
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
  padding: ${space[2]} ${space[6]} ${space[5]};
`
