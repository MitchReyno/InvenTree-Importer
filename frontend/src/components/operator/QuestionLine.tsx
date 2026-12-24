import styled from 'styled-components'
import type { BatchRecordDto } from '@invimport/contracts'
import { HoldIcon, QuestionIcon } from '#/components/ui'
import { LineButton, LineKind as Kind, LineStrip as Strip, linePill } from './line-strip'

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
        <LineButton {...button} aria-label={`Answer ${field}`}>
          {open ? 'Close' : 'Answer'}
        </LineButton>
      )}
    </Strip>
  )
}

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
  ${linePill}
  background: var(--line-tone);
  color: var(--line-on);
`
