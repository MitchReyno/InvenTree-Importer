import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import styled from 'styled-components'
import type { SessionHistoryBriefDto } from '@invimport/contracts'
import { Button } from '#/components/ui'
import type { Standing } from '#/queries/standing'
import { color, space } from '#/theme/generated/tokens'
import { BriefContent } from './BriefContent'

/** An opened brief: its entries once read, a failed read with its retry, or the read under way. */
export function BriefBody({
  brief,
  standing,
  failed,
  retrying,
  retry,
  onRetryGone,
}: {
  /** The brief as this opening of the card read it. */
  brief: SessionHistoryBriefDto | undefined
  /** How that read stands: evidence it shows may have been removed since. */
  standing: Standing
  failed: boolean
  /** The operator's retry is in flight; its button stays so their focus isn't lost. */
  retrying: boolean
  retry: () => void
  /** The retry button went while it had focus, which needs somewhere to go. */
  onRetryGone: () => void
}) {
  const retryable = failed || retrying || standing === 'unavailable'

  // One note in every state, so its button stays as a retry lands.
  return (
    <>
      {(!brief || retryable || standing !== 'current') && (
        <Note role={!brief && retryable ? 'alert' : 'status'}>
          {noteText(brief !== undefined, retryable)}
          {retryable && <RetryButton retrying={retrying} retry={retry} onGone={onRetryGone} />}
        </Note>
      )}
      {brief && <BriefContent item={brief} />}
    </>
  )
}

function RetryButton({
  retrying,
  retry,
  onGone,
}: {
  retrying: boolean
  retry: () => void
  onGone: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const gone = useEffectEvent(onGone)
  // Run just before the button leaves the page, whichever read took it away.
  useLayoutEffect(() => {
    const shown = button.current

    return () => {
      if (shown && document.activeElement === shown) {
        gone()
      }
    }
  }, [])

  return (
    <Button
      ref={button}
      size="sm"
      aria-disabled={retrying || undefined}
      onClick={retrying ? undefined : retry}
    >
      {retrying ? 'Trying again…' : 'Try again'}
    </Button>
  )
}

function noteText(read: boolean, retryable: boolean) {
  if (!read) {
    return retryable
      ? 'The brief this attempt started from couldn’t be read.'
      : 'Reading the brief…'
  }

  return retryable
    ? 'This brief couldn’t be read again, so it may show evidence removed since.'
    : 'Updating…'
}

const Note = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[2]} ${space[3]};
  padding: ${space[3]} ${space[4]};
  border-top: 1px solid ${color.line};
  color: ${color.muted};
`
