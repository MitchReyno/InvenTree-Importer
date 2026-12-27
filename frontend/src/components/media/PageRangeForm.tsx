import { useId } from 'react'
import { useForm } from 'react-hook-form'
import styled from 'styled-components'
import { PDF_EXTRACT_MAX_PAGES } from '@invimport/contracts/media'
import { Banner, Button, Small } from '#/components/ui'
import { Fieldset, Form, TextField } from '#/forms'
import { parsePageRange, type PageRange } from '#/media/page-extract'
import { useReportDirty } from '#/navigation/useReportDirty'
import { space } from '#/theme/generated/tokens'

type Props = {
  /** The document's length, or 0 when it is too long to have been previewed. */
  pageCount: number
  disabled: boolean
  /** Asks for the pages; resolves true once the request is saved. */
  onExtract: (range: PageRange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}

type Fields = { first: string; last: string }

/** Cuts a run of pages out of a PDF into a file of its own; the original is kept unchanged. */
export function PageRangeForm({ pageCount, disabled, onExtract, onDirtyChange }: Props) {
  const helpId = useId()
  const { register, handleSubmit, reset, setError, getValues, formState } = useForm<Fields>({
    defaultValues: { first: '', last: '' },
  })
  useReportDirty(formState.isDirty, onDirtyChange)

  async function cut({ first, last }: Fields) {
    const range = parsePageRange(first, last, pageCount)
    if (typeof range === 'string') {
      setError('root', { message: range })
      return
    }
    if (await onExtract(range)) {
      reset()
      onDirtyChange(false)
    }
  }

  return (
    <Form
      aria-label="Cut pages"
      aria-describedby={helpId}
      // The field's own handler has run, so this reads the numbers just typed.
      onChange={() => onDirtyChange(Object.values(getValues()).some(Boolean))}
      onSubmit={handleSubmit(cut)}
    >
      <Fieldset disabled={disabled || formState.isSubmitting}>
        <Range>
          <TextField label="First page" inputMode="numeric" maxLength={4} {...register('first')} />
          <TextField label="Last page" inputMode="numeric" maxLength={4} {...register('last')} />
          <Button type="submit" disabled={!formState.isDirty}>
            Cut pages
          </Button>
        </Range>
      </Fieldset>
      {formState.errors.root && (
        <div role="alert">
          <Banner tone="bad">{formState.errors.root.message}</Banner>
        </div>
      )}
      <Small id={helpId}>
        Makes a PDF of just those pages, {PDF_EXTRACT_MAX_PAGES} at most, to attach as the
        datasheet. The whole document is kept.
      </Small>
    </Form>
  )
}

const Range = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[5]};
`
