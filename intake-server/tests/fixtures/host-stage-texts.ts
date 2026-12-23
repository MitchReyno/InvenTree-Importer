/**
 * How each `native-agent/3` text follows from `shared-vm-agent/4`'s: a host session has no web
 * access, no guest workspace and no downloads. `text` is `base`, `pack/<stage>` or
 * `guide/<stage>/<section>`; a text not named here is the same under both profiles.
 */
export interface HostTextEdit {
  text: string
  /** Occurs exactly once in `/4`'s text. */
  find: string
  replace: string
}

/** Guide sections only `/4` has: every source this one names is a web site. */
export const HOST_DROPPED_SECTIONS = ['guide/research/nsn-and-data-books']

export const HOST_TEXT_EDITS: HostTextEdit[] = [
  {
    text: 'base',
    find: 'images, documents, web pages and tool results',
    replace: 'images, documents and tool results',
  },
  {
    text: 'base',
    find: '; then earlier stages\' readings and proposals; then web sources.',
    replace: '; then earlier stages\' readings and proposals.',
  },
  {
    text: 'base',
    find: ' Use built-in tools in the guest workspace for scripts and file operations.',
    replace: '',
  },
  {
    text: 'base',
    find: "- Use web search to find sources. WebFetch, where available, returns a summary, so use it to find and skim pages. Use curl for raw pages and documents such as PDF datasheets, where exact values come from. Cite web facts by URL in the proposal's top-level sources.",
    replace:
      "- This session has no web access. Work from your brief, the batch's evidence and documents and the catalogue vocabulary, and say where you looked when they don't settle a value.",
  },
  {
    text: 'pack/examine',
    find: ' Use web search only to read an unfamiliar logo or marking, never to work out what the part is.',
    replace: '',
  },
  {
    text: 'pack/research',
    find: "Never construct a URL from a maker's usual pattern or fill a value from memory of a series.",
    replace: 'Never fill a value from memory of a series.',
  },
  {
    text: 'pack/research',
    find: '- datasheet: the PDF you opened, by URL or as a PDF of the batch, with the 1-based PDF pages for this device. A distributor product page is a web source, not a datasheet.',
    replace:
      '- datasheet: a PDF of the batch you opened, with the 1-based PDF pages for this device.',
  },
  {
    text: 'pack/research',
    find: "- List every web page you read in the top-level sources, by URL. A value may cite a page listed there; a web page can't be in relies_on, and the operator sees it as agent-reported.\n",
    replace: '',
  },
  {
    text: 'pack/research',
    find: ', or {kind: "web_page", url, title} for a page you read',
    replace: '',
  },
  {
    text: 'pack/research',
    find: "datasheet for the maker's datasheet or data book, whoever hosts it; manufacturer_page for any other page on the maker's own site; distributor_page for a seller's page",
    replace:
      "datasheet for the maker's datasheet or data book; manufacturer_page or distributor_page for a saved copy of the maker's own page or a seller's page",
  },
  {
    text: 'pack/research',
    find: 'Guides: modes, nsn-and-data-books, datasheets,',
    replace: 'Guides: modes, datasheets,',
  },
  {
    text: 'guide/research/modes',
    find: '- Search the device marking and every label identifier separately:',
    replace:
      "- Check the batch's documents for the device marking and every label identifier separately:",
  },
  {
    text: 'guide/research/modes',
    find: "- For an NSN, find its record's cross-reference: every part number with its CAGE code and company, and its replacement history (nsn-and-data-books).\n",
    replace: '',
  },
  {
    text: 'guide/research/modes',
    find: 'look for equipment service manuals, replacement-parts lists and maker cross-reference guides.',
    replace: "look for a parts list or cross-reference among the batch's documents.",
  },
  {
    text: 'guide/research/modes',
    find: '- A datasheet fill is a URL or a PDF of the batch. When you have only a URL and the operator should add the PDF, say so in notes.',
    replace: '- A datasheet fill is a PDF of the batch.',
  },
  {
    text: 'guide/research/datasheets',
    find: "- Start with the maker's documentation for the exact type and suffix. For obsolete parts use period data books, ordering guides, military slash sheets and cross-reference manuals.",
    replace:
      "- Your documentation is the batch's PDFs. Prefer the maker's for the exact type and suffix. For an obsolete part a period data book, ordering guide, military slash sheet or cross-reference manual serves too.",
  },
  {
    text: 'guide/research/datasheets',
    find: '- Search scanned books by part number and likely OCR variants (0/O, 1/I/l, 5/S, µ/u). An OCR hit in an index is only a lead to the device page: read the page itself.',
    replace:
      '- In a scanned book, look for the part number and its likely misreads (0/O, 1/I/l, 5/S, µ/u). An index entry is only a lead to the device page: read the page itself.',
  },
  {
    text: 'guide/research/datasheets',
    find: '- Check a download is the PDF you meant: a truncated file or an HTML error page can look like a successful fetch.\n',
    replace: '',
  },
  {
    text: 'guide/research/datasheets',
    find: "- In the guest workspace you can extract a PDF's text and render pages to read tables; read the rendered table and its footnotes, not only the extracted text.\n- A distributor product page is a web source, not a datasheet. A signed or expiring link isn't a usable datasheet URL; say so in notes.",
    replace: '- Read a table together with its footnotes.',
  },
]
