import type { BatchCommands } from '#/context'

/** Batch commands for rendering a batch surface alone; unspecified commands do nothing. */
export function batchCommands(commands: Partial<BatchCommands> = {}): BatchCommands {
  return {
    edit: async () => false,
    answerField: async () => false,
    // A test that gives `edit` alone is told of the edits the page's store sends too.
    editOrUnknown: (commands.edit as BatchCommands['editOrUnknown']) ?? (async () => false),
    forgetUnanswered: () => undefined,
    observe: async () => null,
    problem: '',
    reviewUnread: null,
    read: async () => {
      throw new Error('no batch to read')
    },
    reload: async () => undefined,
    ...commands,
  }
}
