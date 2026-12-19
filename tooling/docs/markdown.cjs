'use strict'
const { posix } = require('node:path')
const Slugger = require('github-slugger').default
const processor = require('unified')
  .unified()
  .use(require('remark-parse').default)
  .use(require('remark-frontmatter').default)
  .use(require('remark-gfm').default)

function visible(node) {
  if (['text', 'inlineCode'].includes(node.type)) {
    return node.value
  }
  if (['image', 'imageReference'].includes(node.type)) {
    return node.alt || ''
  }
  return (node.children || [])
    .map(visible)
    .join(
      ['strong', 'emphasis', 'link', 'paragraph', 'heading', 'delete', 'linkReference'].includes(
        node.type,
      )
        ? ''
        : ' ',
    )
}

function count(s) {
  return s.trim().split(/\s+/).filter(Boolean).length
}

function visit(node, fn) {
  fn(node)
  for (const child of node.children || []) {
    visit(child, fn)
  }
}

function scopeField(node, label) {
  if (
    node?.type !== 'paragraph' ||
    node.children[0]?.type !== 'strong' ||
    visible(node.children[0]) !== label
  ) {
    return false
  }
  const body = node.children
    .slice(1)
    .map(visible)
    .join('')
    .replace(/^[\s:—-]+/, '')
  return /[\p{L}\p{N}]/u.test(body) && !/^(?:TODO|TBD|placeholder)\b/i.test(body)
}

function parse(source) {
  const tree = processor.parse(source)
  const blocks = tree.children.filter((n) => n.type !== 'yaml')
  const scope = ['Purpose', 'Include', 'Exclude']
  const scoped =
    blocks[0]?.type === 'heading' &&
    blocks[0].depth === 1 &&
    scope.every((s, i) => scopeField(blocks[i + 1], s))
  const doc = {
    scoped,
    words: count(visible(tree)),
    examples: 0,
    links: [],
    anchors: new Set(),
    prose: [],
    sections: [],
    required: [],
    hasReading: false,
  }
  const definitions = new Map()
  visit(tree, (node) => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url)
    }
  })
  const slugger = new Slugger()
  let reading = false
  const sections = []
  for (const block of blocks) {
    const line = block.position.start.line
    if (block.type === 'heading') {
      const heading = visible(block)
      if (block.depth <= 2) {
        reading = block.depth === 2 && heading === 'Required reading'
      }
      if (reading) {
        doc.hasReading = true
      }
      while (sections.length && sections.at(-1).depth >= block.depth) {
        sections.pop()
      }
      const section = { line, heading, depth: block.depth, words: 0 }
      sections.push(section)
      doc.sections.push(section)
    }
    const words = count(visible(block))
    for (const section of sections) {
      section.words += words
    }
    if (reading && block.type === 'list') {
      for (const item of block.children) {
        const label = item.children[0]?.children?.[0]
        const trigger = label?.type === 'strong' ? visible(label).toLowerCase() : ''
        const urls = []
        visit(item, (node) => {
          if (node.type === 'link' || node.type === 'linkReference') {
            urls.push(node.url ?? definitions.get(node.identifier))
          }
        })
        doc.required.push({ trigger, urls, line: item.position.start.line })
      }
    }
    visit(block, (node) => {
      const at = node.position.start.line
      if (node.type === 'heading') {
        doc.anchors.add(slugger.slug(visible(node)))
      }
      if (node.type === 'code') {
        doc.examples += count(node.value)
      }
      if (node.type === 'html') {
        for (const match of node.value.matchAll(
          /<[\w-]+\b[^>]*?\s(?:id|name)=["']([^"']+)["']/gi,
        )) {
          doc.anchors.add(match[1])
        }
      }
      if (['link', 'image', 'linkReference', 'imageReference'].includes(node.type)) {
        const url = node.url ?? definitions.get(node.identifier)
        if (url) {
          doc.links.push({ url, line: at, quoted: block.type === 'blockquote' })
        }
      }
      if (block.type !== 'blockquote' && ['paragraph', 'heading'].includes(node.type)) {
        const text = visible(node).replace(/\s+/g, ' ').trim()
        doc.prose.push({ text, line: at, words: count(text), heading: node.type === 'heading' })
      }
    })
  }
  doc.emptyBody =
    scoped &&
    !blocks
      .slice(4)
      .some(
        (n) =>
          n.type !== 'heading' &&
          (n.type === 'code' ||
            (/[\p{L}\p{N}]/u.test(visible(n)) && !/^(TODO|TBD|placeholder)\b/i.test(visible(n)))),
      )
  return doc
}

function resolveLink(file, url) {
  if (/^file:/i.test(url)) {
    throw new Error('Local filesystem URL')
  }
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
    return null
  }
  const hash = url.indexOf('#')
  const raw = (hash < 0 ? url : url.slice(0, hash)).split('?')[0]
  const anchor = hash < 0 ? '' : decodeURIComponent(url.slice(hash + 1))
  const target = decodeURIComponent(raw)
  const path = target
    ? posix
        .normalize(posix.join(target.startsWith('/') ? '.' : posix.dirname(file), target))
        .replace(/\/$/, '')
    : file
  if (path === '..' || path.startsWith('../') || /[\\\0]/.test(path)) {
    throw new Error('Path outside repository')
  }
  return { path, anchor }
}

module.exports = { parse, resolveLink }
