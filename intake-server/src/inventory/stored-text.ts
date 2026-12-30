export { storedText } from '@invimport/contracts'

/** The entities HTML reads without a semicolon, wherever they start: `series&parallel` holds `&para`. */
const BARE_ENTITIES = `
  AElig AMP Aacute Acirc Agrave Aring Atilde Auml COPY Ccedil ETH Eacute Ecirc Egrave Euml
  GT Iacute Icirc Igrave Iuml LT Ntilde Oacute Ocirc Ograve Oslash Otilde Ouml QUOT REG
  THORN Uacute Ucirc Ugrave Uuml Yacute aacute acirc acute aelig agrave amp aring atilde
  auml brvbar ccedil cedil cent copy curren deg divide eacute ecirc egrave eth euml frac12
  frac14 frac34 gt iacute icirc iexcl igrave iquest iuml laquo lt macr micro middot nbsp
  not ntilde oacute ocirc ograve ordf ordm oslash otilde ouml para plusmn pound quot raquo
  reg sect shy sup1 sup2 sup3 szlig thorn times uacute ucirc ugrave uml uuml yacute yen
  yuml
`
  .trim()
  .split(/\s+/)

const BARE_ENTITY = new RegExp(`&(${BARE_ENTITIES.join('|')})`)

/**
 * Whether InvenTree 1.7.8 would take the text for HTML and refuse it (`strip_html_tags`,
 * InvenTree/helpers.py): `<` straight before a letter, `/`, `!` or `?`, or an entity. Any
 * `&name;` counts, known or not.
 */
export function readsAsHtml(text: string) {
  return /<[a-z/!?]|&(#[0-9]|#x[0-9a-f]|[a-z][a-z0-9]+;)/i.test(text) || BARE_ENTITY.test(text)
}
