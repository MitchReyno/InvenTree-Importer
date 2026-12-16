import styled from 'styled-components'
import { useAgentsPageDraft } from '#/context'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import type { ChangeKey, PageProblem } from './page-draft'

/** The attribute a mark names its changed fields in; one mark can stand for several. */
const CHANGES = 'data-agents-changes'

/** Where the Save bar's "Show it" scrolls to: the mark that stands for a changed field. */
export function changeMark(key: ChangeKey) {
  return document.querySelector<HTMLElement>(`[${CHANGES}~="${key}"]`)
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
  if (changed.length === 0) {
    return null
  }
  const elsewhere = changed.some((key) => both.includes(key))

  return (
    <Mark {...{ [CHANGES]: changed.join(' ') }} tabIndex={-1}>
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
