import { useEffect, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import {
  manufacturersNamed,
  type CaptureSnapshotDto,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { ChoicePicker, Input, Label } from '#/forms'
import { categoryChoices } from '#/records/catalogue-drafts'
import {
  forgetSent,
  keepSent,
  refuseSent,
  sentKey,
  useSentAnswer,
  type OpenAnswer,
} from '#/records/sent-answers'
import {
  identityAnswered,
  identityAnswerEdits,
  identityAnswerKind,
} from '#/records/identity-answer'
import { space } from '#/theme/generated/tokens'
import { useReportDirty } from '#/navigation/useReportDirty'
import { SaveRow, useRecordSave, type Save } from './draft'
import { FieldQuestionFigures } from './FieldQuestionFigures'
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
  /** Told once the answer is saved or discarded. */
  onAnswered: () => void
}

type Draft = Required<OpenAnswer['edits']>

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
 * candidate or Answer opens the edit prefilled, and nothing changes until it is confirmed. The
 * answer has one holder at a time: this hook until it is sent, then `sent-answers` until it is
 * saved or discarded, so neither a moved form nor a reload of Processing loses it.
 */
export function useIdentityAnswer({
  batch,
  lotId,
  questions,
  proposedCategoryId,
  save,
  disabled,
  report,
  onAnswered,
}: Props): { unsaved: boolean; held: boolean; form: ReactNode; close: () => void } {
  const mpnQuestion = questions.find((item) => item.field === 'mpn')
  const makerQuestion = questions.find((item) => item.field === 'manufacturer')
  const question = mpnQuestion ?? makerQuestion
  const current: OpenAnswer['answering'] | null = question
    ? { basis: question.basis, identity: question.identity, categoryId: proposedCategoryId }
    : null
  const lot = batch.lots.find((item) => item.id === lotId)
  const kind = identityAnswerKind(batch, lotId)
  const key = sentKey(batch.id, lotId)
  const sent = useSentAnswer(key)
  const [unsent, setUnsent] = useState<OpenAnswer | null>(null)
  const answer = sent ?? unsent
  const open = answer !== null
  // The question the open form answers. A live refresh can replace or close it, and the server
  // must check the answer against the one the operator saw.
  const answering = answer?.answering ?? current
  // The lot's Part may since be an existing one, whose identity is not answered here.
  const answerable = current !== null && kind !== undefined
  const changed = open && current !== null && answer.answering.basis !== current.basis

  const categories = categoryChoices(batch)
  const prefilled: Draft = {
    mpn: answering?.identity?.mpn ?? '',
    manufacturer: answering?.identity?.manufacturer ?? '',
    manufacturerPk: '',
    name: lot?.label ?? '',
    categoryId:
      categories.find((category) => category.value === answering?.categoryId)?.value ?? '',
  }
  // Until the operator changes it, the form holds the agent's values, asked about or not.
  const draft: Draft = { ...prefilled, ...answer?.edits }
  const makers = manufacturersNamed(batch, draft.manufacturer)
  const edited = (Object.keys(draft) as (keyof Draft)[]).some(
    (name) => draft[name] !== prefilled[name],
  )
  const [reading, setReading] = useState(false)
  // An unsaved answer stays when its question closes, so the operator decides what becomes of it.
  const unsaved = edited || reading || sent?.sending === true
  const held = unsaved || sent !== undefined
  useEffect(() => report(unsaved), [unsaved, report])
  useReportDirty(unsaved, report)

  /** Opens the answer if it isn't yet, and changes what is given of it. */
  const change = (next: Partial<OpenAnswer> = {}) => {
    if (!answering) {
      return
    }
    const { edits, ...rest } = next
    const changedTo = {
      answering,
      makerSet: answer?.makerSet ?? false,
      ...rest,
      edits: { ...answer?.edits, ...edits },
    }
    if (sent) {
      keepSent(key, { ...sent, ...changedTo })
    } else {
      setUnsent(changedTo)
    }
  }

  const edit = (edits: OpenAnswer['edits']) => change({ edits })

  // A company was chosen for the name it was offered for.
  const giveMaker = (manufacturer: string) =>
    change({ makerSet: true, edits: { manufacturer, manufacturerPk: '' } })

  const close = () => {
    forgetSent(key)
    setUnsent(null)
    onAnswered()
  }

  const [problem, setProblem] = useState('')
  const { send, problem: saveProblem, busy, retry } = useRecordSave(batch, save)
  const sending = busy || sent?.sending === true
  const off = disabled || sending

  /**
   * Sends the answer, in one edit or two, and says whether it was saved. Each edit is planned on
   * the batch it will apply to, so a manufacturer drafted meanwhile, here or elsewhere, is used.
   */
  const sendAnswer = async (basis: string) => {
    let last = false

    const plan = (on: CaptureSnapshotDto) => {
      const planned = identityAnswerEdits(on, lotId, draft, () => crypto.randomUUID(), batch)
      if ('problem' in planned) {
        return planned
      }
      const [change, then] = planned.edits
      last = !then
      // A manufacturer's draft carries it too, so nothing is drafted for a name that needs a choice.
      const field_basis = { lot_id: lotId, basis, manufacturer_name: planned.manufacturerName }
      return { change, field_basis }
    }

    const step = async (on: CaptureSnapshotDto, after?: string) => {
      const next = plan(on)
      if ('problem' in next) {
        setProblem(next.problem)
        return false
      }
      return send(next.change, next.field_basis, after, plan)
    }

    // A retry can be answered for an edit planned earlier, so the saved batch says what was done.
    const done = (saved: CaptureSnapshotDto | boolean) =>
      typeof saved === 'object' ? identityAnswered(saved, lotId, draft) : saved && last

    const saved = await step(batch)
    if (typeof saved !== 'object' || done(saved)) {
      return done(saved)
    }
    return done(await step(saved, saved.revision))
  }

  const confirm = async () => {
    if (!answer || !answerable || changed) {
      return
    }
    const planned = identityAnswerEdits(batch, lotId, draft, () => crypto.randomUUID())
    if ('problem' in planned) {
      setProblem(planned.problem)
      return
    }
    setProblem('')
    keepSent(key, { ...answer, edits: draft, sending: true })
    setUnsent(null)
    let saved = false
    try {
      saved = await sendAnswer(answer.answering.basis)
    } finally {
      if (saved) {
        close()
      } else {
        refuseSent(key)
      }
    }
  }

  if (!current && !held) {
    // An untouched answer goes with its question, so it isn't open if the question is asked again.
    if (unsent) {
      setUnsent(null)
    }
    return { unsaved, held, form: null, close }
  }

  if (!kind && !held) {
    const elsewhere = (
      <Small>This lot’s Part is an existing InvenTree Part; change its identity in Review.</Small>
    )
    return { unsaved, held, form: elsewhere, close }
  }

  const form = (
    <Form role="group" aria-label="Answer: identity">
      {[mpnQuestion, makerQuestion].map(
        (item) =>
          item && (
            <Shown key={item.field}>
              {item.read_as && <Small>Read as {item.read_as.join(', ')}.</Small>}
              <FieldQuestionFigures
                batch={batch}
                question={item}
                title={item.field === 'mpn' ? 'MPN' : 'Manufacturer'}
              />
            </Shown>
          ),
      )}
      {choicesOf(mpnQuestion).map((option) => (
        <QuestionOption
          key={`mpn:${option.id}`}
          option={option}
          disabled={off}
          onChoose={() => {
            edit({
              mpn: option.value,
              ...(answer?.makerSet
                ? {}
                : { manufacturer: option.manufacturer ?? '', manufacturerPk: '' }),
            })
          }}
        />
      ))}
      {choicesOf(makerQuestion).map((option) => (
        <QuestionOption
          key={`maker:${option.id}`}
          option={option}
          disabled={off}
          onChoose={() => giveMaker(option.value)}
        />
      ))}
      {!open && (
        <Button disabled={off} onClick={() => change()}>
          {choicesOf(mpnQuestion).length || choicesOf(makerQuestion).length
            ? 'Something else'
            : 'Check and answer'}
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
              onChange={(event) => giveMaker(event.target.value)}
            />
          </Label>
          {makers.length > 1 && (
            <ChoicePicker
              label="Which manufacturer"
              noun="manufacturers"
              placeholder="Choose a manufacturer…"
              choices={makers.map(({ pk, label }) => ({ value: pk, label: `${label} (#${pk})` }))}
              value={draft.manufacturerPk}
              disabled={off}
              onChange={(manufacturerPk) => change({ makerSet: true, edits: { manufacturerPk } })}
            />
          )}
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
              <CategoryPicker
                batch={batch}
                label="Category"
                use="part"
                placeholder="Search categories by name or ID"
                clearable
                value={draft.categoryId}
                disabled={off}
                onReading={setReading}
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
          {!answerable && !sending && <QuestionEnded onDiscard={close} />}
          {changed && (
            // The operator checked the values shown, so those stay; only the question moves on.
            <QuestionChanged
              disabled={off}
              onCheck={() => change({ answering: { ...answer.answering, basis: current.basis } })}
            />
          )}
          <SaveRow
            label="Confirm identity"
            disabled={off || reading || !answerable || changed}
            busy={sending}
            problem={problem || saveProblem}
            retry={retry}
            onSave={() => void confirm()}
          >
            {unsaved && answerable && (
              <Button size="sm" variant="ghost" disabled={sending} onClick={close}>
                Discard my answer
              </Button>
            )}
          </SaveRow>
        </Fields>
      )}
    </Form>
  )
  return { unsaved, held, form, close }
}

const Form = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[2]};
`

const Shown = styled.div`
  display: grid;
  gap: ${space[2]};
  width: 100%;
  &:empty {
    display: none;
  }
`

const Fields = styled.div`
  display: grid;
  gap: ${space[2]};
  width: 100%;
`
