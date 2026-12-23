import type { FieldQuestionDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { useRetainedPollInterval, useServerScope } from '#/context'
import type { ProcessingClient } from './types'

/**
 * A `/7` batch's field questions, read only while `demanded`. Under the batch's Processing key, so
 * the live hints, polls and refreshes that reach Processing reach them too.
 */
export function useFieldQuestions(
  processing: ProcessingClient | undefined,
  batchId: string,
  demanded: boolean,
): readonly FieldQuestionDto[] | undefined {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const enabled = demanded && processing?.fieldQuestions !== undefined
  const fresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batchId, 'field-questions'),
    queryFn: () => processing!.fieldQuestions!(batchId),
    enabled,
    refetchInterval: enabled ? pollInterval : false,
  })
  return fresh.data?.questions
}
