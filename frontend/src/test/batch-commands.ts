import type { BatchCommands } from '#/context'

/** Batch commands for rendering a batch surface alone; unspecified commands do nothing. */
export function batchCommands(commands: Partial<BatchCommands> = {}): BatchCommands {
  return {
    edit: async () => false,
    answerField: async () => false,
    editOrUnknown: (...edit) => (commands.edit ?? (async () => false))(...edit),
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
