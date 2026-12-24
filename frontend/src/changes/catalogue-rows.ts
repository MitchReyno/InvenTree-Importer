import type { ManualPreviewDto, PreparationNodeDto } from '@invimport/contracts'

type Node = PreparationNodeDto
type Preview = Pick<ManualPreviewDto, 'supported_effects' | 'catalogue_notes'>

const NEW_DRAFT = ':new:'

/** The draft a new record is created from, which its key ends with; null for any other node. */
export function draftIdOf({ key }: Pick<Node, 'key'>) {
  const at = key.indexOf(NEW_DRAFT)
  return at === -1 ? null : key.slice(at + NEW_DRAFT.length)
}

/** By draft, what the row says when InvenTree has the same name in another case. */
function caseNotes({ supported_effects: effects = [], catalogue_notes: notes = [] }: Preview) {
  return new Map(
    notes.flatMap(({ operation_key: key, existing }) => {
      const effect = effects.find((item) => item.operation_key === key)
      return effect
        ? [
            [
              effect.part_subject_id,
              `InvenTree already has “${existing.label}”, which differs only in case`,
            ] as const,
          ]
        : []
    }),
  )
}

const named = ({ label, state }: Node) => (state === 'new' ? `${label} (new)` : label)

/** Where a new category goes, or which of the records in a new template link’s name are new too. */
function placement(node: Node, nodes: readonly Node[]) {
  const category = nodes.find((item) => item.key === node.parent_key)
  if (node.kind === 'category') {
    return category ? `Under ${named(category)}` : 'Top level'
  }
  // The server labels a link `<template> in <category>`.
  const suffix = category && ` in ${category.label}`
  if (node.kind !== 'category_parameter' || !suffix || !node.label.endsWith(suffix)) {
    return null
  }
  const name = node.label.slice(0, -suffix.length)
  const template = nodes.find((item) => item.kind === 'parameter_template' && item.label === name)
  const added = [
    template?.state === 'new' ? 'parameter' : null,
    category.state === 'new' ? 'category' : null,
  ].filter(Boolean)
  return added.length
    ? `Its ${added.join(' and ')} ${added.length === 1 ? 'is' : 'are'} new too`
    : null
}

/** The preparation's nodes, each new catalogue record saying where it goes or what else is new. */
export function withCatalogueDetails(nodes: Node[], preview: Preview): Node[] {
  const notes = caseNotes(preview)
  return nodes.map((node) => {
    if (node.state !== 'new') {
      return node
    }
    const note = notes.get(draftIdOf(node) ?? '')
    const lines = [node.detail, placement(node, nodes), note].filter(Boolean)
    return lines.length ? { ...node, detail: lines.join(' · ') } : node
  })
}
