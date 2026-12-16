import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import { Button, EventTime, StickyFooter } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { color, space } from '#/theme/generated/tokens'
import { changeMark, problemAnchorId } from './FieldMark'
import { credentialNoun, type CredentialKey } from './page-draft'
import { PROVIDER_LABEL } from './provider-form'

function counted(count: number, one: string, many: string) {
  return count === 1 ? `1 ${one}` : `${count} ${many}`
}

function show(target: HTMLElement | null) {
  target?.scrollIntoView?.({ block: 'center' })
  target?.focus()
}

function heldName(key: CredentialKey) {
  const [, provider, method] = key.split('.') as [string, AgentProviderId, AgentCredentialMethod]

  return `${PROVIDER_LABEL[provider]}’s new ${credentialNoun(provider, method)}`
}

/**
 * The Agents page's one Save, pinned to the bottom of the window while the draft holds unsaved
 * changes or a save's outcome is still open. It counts and names the changes, and reports what
 * the last Save did.
 */
export function PageSaveBar() {
  const page = useAgentsPageDraft()
  const { changes, problems, both, status, busy } = page
  // A refused page whose problems have all been fixed reads as an ordinary draft again.
  const refused = status.kind === 'invalid' && problems.length > 0
  const settled = status.kind === 'idle' || (status.kind === 'invalid' && !refused)
  if (changes.length === 0 && settled && !page.unsettled) {
    return null
  }

  const discard = (
    <Button disabled={busy} onClick={page.discard}>
      Discard
    </Button>
  )
  const save = (
    <Button
      variant="primary"
      disabled={busy}
      // After a conflict, the cards mark a credential changed elsewhere only once this read lands.
      disabledReason={page.readingInUse ? 'Reading which credentials are in use.' : undefined}
      reasonDisplay="quiet"
      onClick={page.save}
    >
      Save changes
    </Button>
  )
  let summary: ReactNode
  let actions: ReactNode
  let urgent = true
  const firstProblem = problems[0]
  const firstBoth = both[0]

  switch (status.kind) {
    case 'saving':
      urgent = false
      summary = <b>Saving…</b>
      actions = (
        <>
          {discard}
          <Button variant="primary" disabled>
            Saving…
          </Button>
        </>
      )
      break
    case 'failed':
      summary = (
        <>
          <b>Couldn’t save. Nothing was changed.</b>
          <Detail>Your edits are still here.</Detail>
        </>
      )
      actions = (
        <>
          {discard}
          <Button variant="primary" onClick={page.tryAgain}>
            Try again
          </Button>
        </>
      )
      break
    case 'unconfirmed':
      summary = (
        <>
          <b>Couldn’t confirm the save.</b>
          <Detail>
            It may have saved. Try again settles that same save and never saves twice; edits made
            since are kept.
          </Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.tryAgain}>
          Try again
        </Button>
      )
      break
    case 'unprovable':
      summary = (
        <>
          <b>This save can no longer be confirmed.</b>
          <Detail>Reload shows what is saved; nothing is sent again.</Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.reload}>
          Reload
        </Button>
      )
      break
    case 'savedUnread':
      summary = (
        <>
          <b>Saved.</b>
          <Detail>The saved settings couldn’t be read just now.</Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.reload}>
          Reload
        </Button>
      )
      break
    case 'conflict':
      summary = (
        <>
          <b>
            Agent settings changed elsewhere at <EventTime at={status.at.toISOString()} />
          </b>
          <Detail>
            Your {counted(changes.length, 'edit is', 'edits are')} kept on top of them.
            {both.length > 0 &&
              ` ${counted(both.length, 'field you changed was', 'fields you changed were')} also changed there, and marked. Check, then save.`}
          </Detail>
        </>
      )
      actions = (
        <>
          {firstBoth && <Button onClick={() => show(changeMark(firstBoth))}>Show it</Button>}
          {discard}
          {save}
        </>
      )
      break
    case 'expired':
      summary = (
        <>
          <b>{heldName(status.key)} wasn’t saved in time</b>
          <Detail>
            A checked credential is held for an hour. Add it again to save it; your other edits are
            still here.
          </Detail>
        </>
      )
      actions = (
        <>
          {discard}
          {status.canSaveRest && (
            <Button variant="primary" onClick={page.saveRest}>
              Save the rest
            </Button>
          )}
        </>
      )
      break
    case 'idle':
    case 'invalid':
      if (refused) {
        summary = (
          <>
            <b>Can’t save: {counted(problems.length, 'problem', 'problems')}</b>
            <Detail>
              {problems.length === 1 && firstProblem?.code === 'no_provider'
                ? firstProblem.text
                : 'Your changes are kept. Each problem is marked where it is.'}
            </Detail>
          </>
        )
        actions = (
          <>
            {firstProblem && firstProblem.key !== 'providers' && (
              <Button
                onClick={() => show(document.getElementById(problemAnchorId(firstProblem.key)))}
              >
                Show first problem
              </Button>
            )}
            {discard}
            {save}
          </>
        )
      } else {
        urgent = false
        summary = (
          <>
            <b>{counted(changes.length, 'unsaved change', 'unsaved changes')}</b>
            <Detail>{changes.map((change) => change.label).join(', ')}</Detail>
          </>
        )
        actions = (
          <>
            {discard}
            {save}
          </>
        )
      }
  }

  return (
    <StickyFooter
      label="Unsaved changes"
      summary={<Summary role={urgent ? 'alert' : 'status'}>{summary}</Summary>}
      primary={<Actions>{actions}</Actions>}
    />
  )
}

const Summary = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[2]} ${space[4]};
`

const Detail = styled.span`
  color: ${color.muted};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
