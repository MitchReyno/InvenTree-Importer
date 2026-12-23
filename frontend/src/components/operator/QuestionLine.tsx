import styled, { css } from 'styled-components'
import type { BatchRecordDto } from '@invimport/contracts'
import { HoldIcon, QuestionIcon, media } from '#/components/ui'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'

type LineKind = NonNullable<BatchRecordDto['asked']>[number]['line']

const LABELS: Record<LineKind, string> = {
  question: 'Question',
  holds_stages: 'Holds Research and Images',
  holds_approval: 'Holds approval',
}

type Props = {
  line: LineKind
  /** The field asked about, which names the Answer button. */
  field: string
  /** The question; a general sentence until it has been read. */
  prompt?: string
  open: boolean
  /** Opens or closes the question in place; absent until it can be answered. */
  onToggle?: () => void
  /** The panel the line opens. */
  controls?: string
  /** In a table: the whole line is the button. */
  compact?: boolean
}

/** The line under a field that is asked about, saying what waits for the answer. */
export function QuestionLine({
  line,
  field,
  prompt = 'A question about this value is open.',
  open,
  onToggle,
  controls,
  compact = false,
}: Props) {
  const tone = line === 'question' ? 'question' : 'hold'
  const words = (
    <>
      <Kind>
        {tone === 'question' ? <QuestionIcon /> : <HoldIcon />}
        {LABELS[line]}
      </Kind>
      <Prompt title={prompt} data-open={open || undefined}>
        {prompt}
      </Prompt>
    </>
  )
  const button = {
    type: 'button' as const,
    'aria-expanded': open,
    'aria-controls': open ? controls : undefined,
    onClick: onToggle,
  }

  if (compact && onToggle) {
    return (
      <Strip
        as="button"
        {...button}
        aria-label={`Answer ${field}. ${LABELS[line]}: ${prompt}`}
        data-tone={tone}
      >
        {words}
        <Go aria-hidden="true">{open ? 'Close' : 'Answer ›'}</Go>
      </Strip>
    )
  }

  return (
    <Strip data-tone={tone} role="group" aria-label={`${field}: ${LABELS[line]}`}>
      {words}
      {onToggle && (
        <Answer {...button} aria-label={`Answer ${field}`}>
          {open ? 'Close' : 'Answer'}
        </Answer>
      )}
    </Strip>
  )
}

const pill = css`
  flex: none;
  margin-left: auto;
  padding: ${space[1]} ${space[4]};
  border-radius: ${radius.pill};
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.bodyStrong.weight};
`

const Kind = styled.span`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: ${space[2]};
  color: var(--line-tone);
  font-weight: ${typeVar.bodyStrong.weight};
  svg {
    flex: none;
    width: 13px;
    height: 13px;
  }
`

const Prompt = styled.span`
  min-width: 0;
  overflow: hidden;
  font-style: italic;
  text-overflow: ellipsis;
  white-space: nowrap;
  &[data-open] {
    white-space: normal;
    overflow-wrap: anywhere;
  }
`

const Go = styled.span`
  ${pill}
  background: var(--line-tone);
  color: var(--line-on);
`

const Answer = styled.button`
  ${pill}
  border: 1px solid currentColor;
  background: ${color.surface};
  color: var(--line-tone);
  font-family: inherit;
  cursor: pointer;
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const Strip = styled.div`
  display: flex;
  box-sizing: border-box;
  align-items: center;
  gap: ${space[4]};
  width: 100%;
  min-width: 0;
  padding: ${space[2]} ${space[2]} ${space[2]} ${space[4]};
  border: 0;
  border-radius: ${radius.sm};
  background: var(--line-ground);
  color: ${color.fg};
  font: inherit;
  font-size: ${typeVar.small.size};
  text-align: left;
  &[data-tone='question'] {
    --line-tone: ${color.accent};
    --line-on: ${color.onAccent};
    --line-ground: ${color.accentWeak};
  }
  &[data-tone='hold'] {
    --line-tone: ${color.hold};
    --line-on: ${color.onHold};
    --line-ground: ${color.holdWeak};
  }
  button& {
    cursor: pointer;
    ${media.compact} {
      min-height: ${size.touch};
    }
  }
`
