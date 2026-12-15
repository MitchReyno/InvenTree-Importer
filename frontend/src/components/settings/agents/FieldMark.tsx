import styled from 'styled-components'
import { useAgentsPageDraft } from '#/context'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import type { ChangeKey, PageProblem } from './page-draft'

/** Where the Save bar's "Show it" scrolls to: the mark of a changed field. */
export function changeAnchorId(key: ChangeKey) {
  return `agents-change-${key.replaceAll('.', '-')}`
}

/** Where "Show first problem" scrolls to: the words of a refused field. */
export function problemAnchorId(key: PageProblem['key']) {
  return `agents-problem-${key.replaceAll('.', '-')}`
}

/**
 * The mark beside a field the draft changes: a dot, and "changed in both places" when a save
 * elsewhere changed it too. Renders nothing for a field as saved.
 */
export function FieldMark({ keys }: { keys: readonly ChangeKey[] }) {
  const { changes, both } = useAgentsPageDraft()
  const changed = keys.filter((key) => changes.some((change) => change.key === key))
  const first = changed[0]
  if (!first) {
    return null
  }
  const elsewhere = changed.some((key) => both.includes(key))

  return (
    <Mark id={changeAnchorId(first)} tabIndex={-1}>
      <Dot
        role="img"
        aria-label={elsewhere ? 'Changed here and elsewhere' : 'Changed, not saved'}
      />
      {elsewhere && <Both>Changed in both places</Both>}
    </Mark>
  )
}

/** The words Save refused a field for, shown where the field is. */
export function FieldProblem({ keys }: { keys: readonly PageProblem['key'][] }) {
  const { problems } = useAgentsPageDraft()
  const shown = problems.filter((problem) => keys.includes(problem.key))
  const first = shown[0]
  if (!first) {
    return null
  }

  return (
    <Problem id={problemAnchorId(first.key)} tabIndex={-1}>
      {shown.map((problem) => problem.text).join(' ')}
    </Problem>
  )
}

const Mark = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[2]};
`

const Dot = styled.span`
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: ${radius.round};
  background: ${color.accent};
`

const Both = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.warn};
`

const Problem = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.bad};
`
