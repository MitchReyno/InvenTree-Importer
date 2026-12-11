import styled from 'styled-components'
import { color, radius, space } from '#/theme/generated/tokens'
import { Button, Pill, Small } from '#/components/ui'

type Props = {
  role: 'manufacturer' | 'supplier'
  proposed: { name: string; reason: string }
  likely: { label: string; reason: string } | null
  scope: string
  onUseLikely: () => void
  /** What the deployment can do with a new company of this role, as the records read says. */
  note: string
  /** Present when the deployment can create this company: drafts it and uses it. */
  onCreate?: () => void
  disabled?: boolean
}

/**
 * A proposed new company: use the likely existing match, pick another, or, where the deployment
 * can create one, draft it. Each choice states what changes.
 */
export function CompanyDecision({
  role,
  proposed,
  likely,
  scope,
  onUseLikely,
  note,
  onCreate,
  disabled = false,
}: Props) {
  return (
    <Card aria-label={`Proposed new ${role}: ${proposed.name}`}>
      <Head>
        <strong>{proposed.name}</strong>
        <Pill tone="warn">Needs a decision</Pill>
      </Head>
      <Small>Proposed because: {proposed.reason}</Small>
      {likely && (
        <Option>
          <Button size="sm" disabled={disabled} onClick={onUseLikely}>
            Use {likely.label}
          </Button>
          <Small>{likely.reason}</Small>
        </Option>
      )}
      {onCreate && (
        <Option>
          <Button size="sm" disabled={disabled} onClick={onCreate}>
            Create {proposed.name} as a new {role}
          </Button>
          <Small>It is kept with this batch as a draft until it is created.</Small>
        </Option>
      )}
      <Small>Or pick another observed {role} below.</Small>
      <Small>{note}</Small>
      <Small>{scope}</Small>
    </Card>
  )
}

const Card = styled.section`
  display: grid;
  gap: ${space[4]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
`
const Head = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[4]};
`
const Option = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
