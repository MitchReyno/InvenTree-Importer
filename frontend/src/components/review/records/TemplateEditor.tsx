import { useState } from 'react'
import {
  isDraftReference,
  parameterNamesDraft,
  recordScope,
  specReferenceLabel,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { mappingsFor, partName, partTemplates, referenceTo, specOf } from '#/records/model'
import { useReadCount } from '#/capture/useReadCount'
import { Small } from '#/components/ui'
import { MappingPicker } from '#/components/capture/MappingPicker'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { CheckboxLabel, Fieldset } from '#/forms'
import { PartsJoined } from './PartsJoined'
import { SaveRow, useDraft, useRecordSave, useShownAtPick, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  pk: string
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

type Draft = {
  template: string
  mappings: Record<string, string>
  exclude: string[]
  /** The Parts the choice was shown as reaching, so one that joined since isn't changed unseen. */
  parts?: string[]
}

/** Maps a template to another across every Part using it, with a mapping per category. */
export function TemplateEditor({ batch, pk, save, disabled, report }: Props) {
  const [draft, setDraft, , reset, { reading, setReading, amend }] = useDraft<Draft>(
    { template: '', mappings: {}, exclude: [] },
    report,
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const target = { kind: 'parameter_template' as const, pk }
  const partIds = recordScope(batch, target).partIds
  // A Part in a draft category has no existing mapping to take, and one whose parameter uses a
  // draft link would leave the draft with no base, so both are always left out.
  const inDraftCategory = partIds.filter((id) => {
    const spec = specOf(batch, id)
    return spec !== null && isDraftReference(spec.category)
  })
  const onDraftLink = partIds.filter((id) => {
    const parameter = specOf(batch, id)?.parameters.find(
      (item) => 'pk' in item.template && item.template.pk === pk,
    )
    return (
      !inDraftCategory.includes(id) && parameter !== undefined && parameterNamesDraft(parameter)
    )
  })
  const leftOut = [...inDraftCategory, ...onDraftLink]
  const reached = partIds.filter((id) => !leftOut.includes(id))
  const [readingTemplate, setReadingTemplate] = useState(false)
  const onReading = useReadCount(setReading)
  const [shown, onTemplate] = useShownAtPick(reached, (now) => {
    setReadingTemplate(now)
    onReading(now)
  })
  const seen = draft.parts ?? shown

  // An emptied choice is no draft; any other keeps the Parts it was shown as reaching.
  const edit = (next: Draft) =>
    next.template || next.exclude.length ? setDraft({ ...next, parts: seen }) : reset()

  const edited = draft.template !== '' || draft.exclude.length > 0
  const joined = busy || !edited ? [] : reached.filter((id) => !seen.includes(id))
  const categories = [
    ...new Map(
      partIds.flatMap((id) => {
        const spec = specOf(batch, id)
        if (!spec) {
          return []
        }
        if (!('pk' in spec.category)) {
          return []
        }
        const label = specReferenceLabel(batch, spec.category) ?? spec.category.pk
        return [[spec.category.pk, label] as const]
      }),
    ),
  ]
  const templates = partTemplates(batch).filter((item) => item.pk !== pk)
  const template = templates.find((item) => item.id === draft.template)
  const mapped = categories.map(([category, label]) => {
    const choices = template ? mappingsFor(batch, category, template.pk) : []
    const value = draft.mappings[category] ?? ''
    return { category, label, choices, value, chosen: choices.find((item) => item.id === value) }
  })
  const outdated = mapped.some(({ value, chosen }) => value && !chosen)

  function submit() {
    if (!template) {
      return
    }
    void send({
      kind: 'record',
      target,
      operation: {
        op: 'map_template',
        template: referenceTo(template),
        category_mappings: mapped.flatMap(({ chosen }) => (chosen ? [referenceTo(chosen)] : [])),
        exclude_parts: [...new Set([...draft.exclude, ...leftOut])],
        base_parts: seen,
      },
    })
  }

  return (
    <>
      <RecordPicker
        batch={batch}
        kind="parameter_template"
        label="Use another template"
        clearable
        placeholder="Choose a template…"
        choices={templates.map((item) => ({ value: item.id, label: item.label }))}
        exclude={[pk]}
        value={draft.template}
        disabled={disabled || busy}
        onReading={onTemplate}
        onChange={(value) => edit({ ...draft, template: value, mappings: {} })}
      />
      {template &&
        mapped.map(({ category, label, choices, value }) => (
          <MappingPicker
            key={`${category}:${template.pk}`}
            batch={batch}
            category={category}
            template={template.pk}
            label={`Mapping in ${label}`}
            placeholder="Choose a mapping…"
            choices={[
              { value: '', label: `No mapping in ${label}` },
              ...choices.map((item) => ({
                value: item.id,
                label: item.label,
              })),
            ]}
            value={value}
            disabled={disabled || busy || readingTemplate}
            onReading={onReading}
            onChange={(next) =>
              // A read can end after another template is chosen.
              amend((now) =>
                now.template === draft.template
                  ? { ...now, mappings: { ...now.mappings, [category]: next } }
                  : now,
              )
            }
          />
        ))}
      <Fieldset>
        <legend>Leave out</legend>
        {partIds.map((id) => (
          <CheckboxLabel key={id}>
            <input
              type="checkbox"
              aria-label={`Exclude ${partName(batch, id)}`}
              checked={draft.exclude.includes(id) || leftOut.includes(id)}
              disabled={disabled || busy || leftOut.includes(id)}
              // TODO(#1968): drops a mapping read since this was drawn.
              onChange={(event) =>
                edit({
                  ...draft,
                  exclude: event.target.checked
                    ? [...draft.exclude, id]
                    : draft.exclude.filter((item) => item !== id),
                })
              }
            />
            {partName(batch, id)}
          </CheckboxLabel>
        ))}
      </Fieldset>
      <PartsJoined
        label="Parts using this template"
        parts={joined.map((id) => partName(batch, id))}
        disabled={disabled || busy || reading}
        onKeep={() => setDraft({ ...draft, parts: reached })}
        onTake={reset}
      />
      {inDraftCategory.length > 0 && (
        <Small>
          Left out: {inDraftCategory.map((id) => partName(batch, id)).join(', ')}. A new category
          has no existing mapping for another template, so its Parts keep this one.
        </Small>
      )}
      {onDraftLink.length > 0 && (
        <Small>
          Left out: {onDraftLink.map((id) => partName(batch, id)).join(', ')}. Its parameter uses a
          new link; change it on that Part’s parameter instead.
        </Small>
      )}
      <SaveRow
        disabled={disabled || reading || !template || outdated || joined.length > 0}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={submit}
      />
      <Small>
        Each category needs a mapping for the new template; a category with none is refused unless
        its Parts are left out. Only an existing template can be chosen here.
      </Small>
    </>
  )
}
