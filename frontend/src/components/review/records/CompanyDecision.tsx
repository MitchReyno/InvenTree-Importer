import styled from 'styled-components'

import { Button, Pill, Small } from '#/components/ui'
import { color, radius, space } from '#/theme/generated/tokens'

type Props = {
  role: 'manufacturer' | 'supplier'
  proposed: { name: string; reason: string }
  likely: { label: string; reason: string } | null
  scope: string
  onUseLikely: () => void
  /** What the deployment can do with a new company of this role, as the records read says. */
  note: string
  /**
   * Present when the deployment can create this company: drafts it, or uses the batch's draft
   * of it, on the Part. `label` names which, and `detail` says what happens.
   */
  create?: { label: string; detail: string; onClick: () => void }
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
  create,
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
      {create && (
        <Option>
          <Button size="sm" disabled={disabled} onClick={create.onClick}>
            {create.label}
          </Button>
          <Small>{create.detail}</Small>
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
