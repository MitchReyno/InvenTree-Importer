import type { EffectAnswerDto, EffectAnswersDto } from '@invimport/contracts'
import { Paragraph, Small } from '#/components/ui'
import { CommandButton } from './CommandButton'

type Check = NonNullable<EffectAnswersDto['check']>

const listed = new Intl.ListFormat('en')
const FIELD_NAMES: Record<string, string> = { data: 'value', content: 'text' }

/** What the latest check of a record found when it isn't what was sent. */
function found({ remote_pk: pk, found: result, fields }: Check, noun: string) {
  switch (result) {
    case 'differs': {
      const names = fields.map((field) => FIELD_NAMES[field] ?? field.replaceAll('_', ' '))
      const where = names.length ? ` in its ${listed.format(names)}` : ''
      return `The ${noun} #${pk} differs from what was sent${where}.`
    }
    case 'elsewhere':
      return `The ${noun} #${pk} belongs to another record, so it isn’t this one.`
    case 'older':
      return `The ${noun} #${pk} was in InvenTree before this was sent, so it isn’t this one.`
    case 'missing':
      return `InvenTree has no ${noun} #${pk}.`
    case 'unreadable':
      return `InvenTree didn’t give a readable ${noun} #${pk}. Check it again.`
  }
}

interface Props {
  check: Check
  noun: string
  busy: boolean
  answer: (answer: EffectAnswerDto) => void
}

/** The record last checked for an effect, and the choice to keep it though it differs. */
export function RecordCheck({ check, noun, busy, answer }: Props) {
  return (
    <>
      <Paragraph role="status">{found(check, noun)}</Paragraph>
      {check.keepable && (
        <>
          <Small>
            Keeping it ends this step: this round writes nothing more to it, and sends nothing that
            needs it.
          </Small>
          <CommandButton
            disabled={busy}
            onClick={() => answer({ kind: 'keep_as_found', remote_pk: check.remote_pk })}
          >
            Keep #{check.remote_pk} as it is
          </CommandButton>
        </>
      )}
    </>
  )
}
