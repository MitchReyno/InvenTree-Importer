import { useState, type FormEvent } from 'react'
import styled from 'styled-components'
import type {
  EffectAnswerDto,
  EffectAnswersDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { answerMinute } from '#/changes/answer-due'
import { typedRecord, type LostRecord } from '#/changes/lost-records'
import { EventTime, Link, Paragraph, Small } from '#/components/ui'
import { Form, TextField } from '#/forms'
import { CommandButton } from './CommandButton'
import { MatchingStockList } from './MatchingStockList'

interface Props {
  kind: SupportedEffectResultDto['kind']
  answers: NonNullable<EffectAnswersDto['lost']>
  lost?: LostRecord
  locationName?: (pk: string) => string | undefined
  targetUrl: string | null
  busy: boolean
  answer: (answer: EffectAnswerDto) => void
}

/** Naming the record a write may have made, or saying that it made none. */
export function LostRecordAnswers({
  kind,
  answers,
  lost,
  locationName,
  targetUrl,
  busy,
  answer,
}: Props) {
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string>()
  const { matching_stock: matching, not_made_ready: ready } = answers

  const nameRecord = (pk: string) => answer({ kind: 'name_record', remote_pk: pk })

  function check(event: FormEvent) {
    event.preventDefault()
    const record = typedRecord(typed, kind, targetUrl)
    setError('error' in record ? record.error : undefined)
    if ('pk' in record) {
      nameRecord(record.pk)
    }
  }

  return (
    <>
      {matching.length > 0 && (
        <>
          <Paragraph role="status">
            You said nothing was made, but InvenTree has stock equal to what was sent. Say which
            item this round made, or that none of these is it.
          </Paragraph>
          <MatchingStockList
            items={matching}
            locationName={locationName}
            targetUrl={targetUrl}
            busy={busy}
            use={nameRecord}
          />
        </>
      )}
      {answers.stock_unread && (
        <Paragraph role="status">
          You said nothing was made, but looking through InvenTree’s stock didn’t finish, so nothing
          was settled. Answer again.
        </Paragraph>
      )}
      <LookUp onSubmit={check} noValidate>
        <TextField
          label={`ID or link of the ${lost?.noun ?? 'record'} in InvenTree`}
          help={
            targetUrl && lost?.listPath ? (
              <Link href={`${targetUrl}${lost.listPath}`}>Find its ID in InvenTree’s own list</Link>
            ) : (
              'If you find it, enter its ID. It is only read, and used if it equals what was sent.'
            )
          }
          error={error}
          value={typed}
          disabled={busy}
          onChange={(event) => setTyped(event.target.value)}
        />
        <CommandButton type="submit" disabled={busy || !typed.trim()}>
          Check it
        </CommandButton>
      </LookUp>
      <Small>
        If it isn’t there, say so. This round then sends neither this step nor anything that needs
        it again.{' '}
        {!ready && (
          <>
            InvenTree may still be finishing it, so this can be answered from{' '}
            <EventTime at={answerMinute(answers.not_made_from)} clockToday />.
          </>
        )}
      </Small>
      <CommandButton
        disabled={busy || !ready}
        onClick={() =>
          answer({ kind: 'settle_not_made', not_these: matching.map((item) => item.pk) })
        }
      >
        {matching.length ? 'Nothing was made: none of these is it' : 'Nothing was made'}
      </CommandButton>
    </>
  )
}

const LookUp = styled(Form)`
  button {
    justify-self: start;
  }
`
