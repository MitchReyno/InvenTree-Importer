import styled from 'styled-components'
import type { BatchRecordDto } from '@invimport/contracts'
import { Pill, Small } from '#/components/ui'
import { color, radius, space, type } from '#/theme/generated/tokens'

const DECISIONS: Record<NonNullable<BatchRecordDto['match_target']>['decision'], string> = {
  add_stock: 'Add stock to',
  fill_gaps: 'Fill what’s missing on',
}

const STATES: Record<NonNullable<BatchRecordDto['fills']>[number]['state'], string> = {
  ready: 'One approval applies it',
  needs_confirmation: 'Waits for you',
  needs_file: 'Needs a file',
}

/**
 * The existing Part a `/7` lot's Match decision targets, and what one approval can add to it: a
 * confirmed Part image, or under fill what's missing a confirmed datasheet or key parameter.
 */
export function ExistingPartFills({ record }: { record: BatchRecordDto }) {
  const target = record.match_target
  if (!target) {
    return null
  }
  const fills = record.fills ?? []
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
              <Item key={`${fill.kind}:${fill.label}`}>
                <span>{fill.label}</span>
                <Pill tone={fill.state === 'ready' ? 'ok' : 'warn'}>{STATES[fill.state]}</Pill>
                <Small>{fill.detail}</Small>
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
