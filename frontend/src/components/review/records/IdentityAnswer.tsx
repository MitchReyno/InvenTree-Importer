import { useEffect, useState } from 'react'
import styled from 'styled-components'
import type { CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { ChoicePicker, Input, Label } from '#/forms'
import { categoryChoices } from '#/records/catalogue-drafts'
import { identityAnswerEdits, identityAnswerKind } from '#/records/identity-answer'
import { space } from '#/theme/generated/tokens'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'
import { QuestionChanged, QuestionEnded } from './QuestionChanged'
import { QuestionOption } from './QuestionOption'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  /** The lot's MPN and manufacturer questions, which share one basis. */
  questions: readonly FieldQuestionDto[]
  /** The category Research proposes for the lot's new Part. */
  proposedCategoryId?: string
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** What an open form answers and starts from, as the operator saw it when they opened it. */
type Answering = Pick<FieldQuestionDto, 'basis' | 'identity'> & { categoryId?: string }

/** Each option with the value it stands for: its label may be shortened or read "Keep …". */
function choicesOf(question: FieldQuestionDto | undefined) {
  const values = question?.identity?.options ?? []
  return question?.step.answer.kind === 'choice'
    ? question.step.answer.options.flatMap((option, index) =>
        values[index] ? [{ ...option, ...values[index] }] : [],
      )
    : []
}

/**
 * Answers a lot's MPN and manufacturer together, as Review's identity edit does (design D6): a
 * candidate or Answer opens the edit prefilled, and nothing changes until it is confirmed.
 */
export function IdentityAnswer({
  batch,
  lotId,
  questions,
  proposedCategoryId,
  save,
  disabled,
  report,
}: Props) {
  const mpnQuestion = questions.find((item) => item.field === 'mpn')
  const makerQuestion = questions.find((item) => item.field === 'manufacturer')
  const question = mpnQuestion ?? makerQuestion
  const current: Answering | null = question
    ? { basis: question.basis, identity: question.identity, categoryId: proposedCategoryId }
    : null
  const lot = batch.lots.find((item) => item.id === lotId)
  const kind = identityAnswerKind(batch, lotId)
  // The question the open form answers. A live refresh can replace or close it, and the server
  // must check the answer against the one the operator saw.
  const [answering, setAnswering] = useState<Answering | null>(null)
  const open = answering !== null
  // The lot's Part may since be an existing one, whose identity is not answered here.
  const answerable = current !== null && kind !== undefined
  const changed = open && current !== null && answering.basis !== current.basis
  const { identity, categoryId: startCategory } = answering ?? current ?? {}

  const start = () => setAnswering((held) => held ?? current)

  const categories = categoryChoices(batch)
  // Until the operator changes it, the form holds the agent's values, asked about or not.
  const [draft, setDraft, dirty, reset] = useDraft(
    {
      mpn: identity?.mpn ?? '',
      manufacturer: identity?.manufacturer ?? '',
      name: lot?.label ?? '',
      categoryId: categories.find((category) => category.value === startCategory)?.value ?? '',
    },
    report,
  )

  const edit = (values: Partial<typeof draft>) => setDraft({ ...draft, ...values })

  // An MPN brings its own manufacturer until the operator gives one.
  const [makerSet, setMakerSet] = useState(false)

  const close = () => {
    reset()
    setMakerSet(false)
    setAnswering(null)
  }

  const [problem, setProblem] = useState('')
  // The revision a new manufacturer was drafted from: the start follows once the batch is newer.
  const [draftedAt, setDraftedAt] = useState<string | null>(null)
  const { send, problem: saveProblem, busy, retry } = useRecordSave(batch, save)
  const off = disabled || busy

  const confirm = async () => {
    if (!answering || !answerable || changed) {
      return
    }
    const planned = identityAnswerEdits(batch, lotId, draft, () => crypto.randomUUID())
    if ('problem' in planned) {
      setProblem(planned.problem)
      return
    }
    setProblem('')
    const [first, then] = planned.edits
    if (then) {
      // Only the edit that sets the identity answers the question.
      const from = batch.revision
      if (await send(first)) {
        setDraftedAt(from)
      }
      return
    }
    if (await send(first, { lot_id: lotId, basis: answering.basis })) {
      close()
    }
  }

  // Sent from this render's commands, which name the revision the draft was saved at.
  useEffect(() => {
    if (draftedAt !== null && batch.revision !== draftedAt) {
      setDraftedAt(null)
      void confirm()
    }
    // Runs once the batch holds the draft, not on every change to the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.revision, draftedAt])

  // An unsaved answer stays when its question closes, so the operator decides what becomes of it.
  const unsaved = open && dirty
  if (!current && !unsaved) {
    return null
  }

  if (!kind && !unsaved) {
    return (
      <li>
        <Small>This lot’s Part is an existing InvenTree Part; change its identity in Review.</Small>
      </li>
    )
  }

  return (
    <li>
      <Form role="group" aria-label="Answer: identity">
        {choicesOf(mpnQuestion).map((option) => (
          <QuestionOption
            key={`mpn:${option.id}`}
            option={option}
            disabled={off}
            onChoose={() => {
              edit({
                mpn: option.value,
                ...(makerSet ? {} : { manufacturer: option.manufacturer ?? '' }),
              })
              start()
            }}
          />
        ))}
        {choicesOf(makerQuestion).map((option) => (
          <QuestionOption
            key={`maker:${option.id}`}
            option={option}
            disabled={off}
            onChoose={() => {
              setMakerSet(true)
              edit({ manufacturer: option.value })
              start()
            }}
          />
        ))}
        {!open && (
          <Button disabled={off} onClick={start}>
            Answer
          </Button>
        )}
        {open && (
          <Fields>
            <Label>
              MPN
              <Input
                value={draft.mpn}
                maxLength={256}
                disabled={off}
                onChange={(event) => edit({ mpn: event.target.value })}
              />
            </Label>
            <Label>
              Manufacturer
              <Input
                value={draft.manufacturer}
                maxLength={256}
                disabled={off}
                onChange={(event) => {
                  setMakerSet(true)
                  edit({ manufacturer: event.target.value })
                }}
              />
            </Label>
            {kind !== 'set_mpn' && (
              <>
                <Label>
                  New Part name
                  <Input
                    value={draft.name}
                    maxLength={256}
                    disabled={off}
                    onChange={(event) => edit({ name: event.target.value })}
                  />
                </Label>
                <ChoicePicker
                  label="Category"
                  clearable
                  noun="categories"
                  placeholder="Choose a category…"
                  choices={categories.map(({ value, label }) => ({ value, label }))}
                  value={draft.categoryId}
                  disabled={off}
                  onChange={(categoryId) => edit({ categoryId })}
                />
              </>
            )}
            <Small>
              {kind === 'set_mpn'
                ? 'Confirming sets the Part’s MPN and manufacturer, as the operator’s.'
                : 'Confirming starts the lot’s Part with this MPN and manufacturer, as the operator’s.'}{' '}
              A manufacturer not in InvenTree is added as a new one.
            </Small>
            {!answerable && !busy && <QuestionEnded disabled={off} onDiscard={close} />}
            {changed && (
              // The operator checked the values shown, so those stay; only the question moves on.
              <QuestionChanged
                disabled={off}
                onCheck={() => setAnswering({ ...answering, basis: current.basis })}
              />
            )}
            <SaveRow
              label="Confirm identity"
              disabled={off || !answerable || changed}
              busy={busy}
              problem={problem || saveProblem}
              retry={retry}
              onSave={() => void confirm()}
            />
          </Fields>
        )}
      </Form>
    </li>
  )
}

const Form = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[2]};
`

const Fields = styled.div`
  display: grid;
  gap: ${space[2]};
  width: 100%;
`
