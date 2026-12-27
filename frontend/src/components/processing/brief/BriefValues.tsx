import { VALUE_FIELD_WORDS, valueText, type RecordValue, type ValueUse } from '@invimport/contracts'
import type { BriefValue } from '#/processing/brief-view'
import { BriefHeading, BriefMuted, BriefRow, BriefRows, BriefSection, Yours } from './brief-styles'

const HEADING = 'The lot’s values'

const USE_WORDS: Partial<Record<ValueUse, string>> = {
  provisional: 'unconfirmed',
  held: 'waiting for you',
  blank: 'not used',
}

/** Whether a stage's value counted when the session read it; one that did needs no words. */
const statusWords = ({ from, used }: BriefValue) =>
  from?.kind === 'agent' ? USE_WORDS[used] : undefined

/** The quantity, packaging, date code and condition in force for the lot, and whose each is. */
export function BriefValues({ values }: { values: readonly BriefValue[] }) {
  if (values.length === 0) {
    return null
  }
  return (
    <BriefSection>
      <BriefHeading>{HEADING}</BriefHeading>
      <BriefRows aria-label={HEADING}>
        {values.map((item) => {
          const text = valueText(
            item.field,
            (item.value ?? null) as RecordValue | null,
            item.from?.kind,
          )
          const use = statusWords(item)
          return (
            <BriefRow key={item.field}>
              <span>
                {item.from?.kind === 'operator' && (
                  <>
                    <Yours>Yours</Yours>{' '}
                  </>
                )}
                {VALUE_FIELD_WORDS[item.field]} <b>{text ?? 'not given'}</b>
                {use && <BriefMuted> · {use}</BriefMuted>}
              </span>
            </BriefRow>
          )
        })}
      </BriefRows>
    </BriefSection>
  )
}
