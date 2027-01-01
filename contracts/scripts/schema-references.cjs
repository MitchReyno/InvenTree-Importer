const { mapSubschemas } = require('../src/validation-schemas.ts')

const COMPONENT_PREFIX = '#/components/schemas/'

/**
 * The registry as OpenAPI components, with each exact copy of a registered schema replaced by a
 * `$ref` to it. The registry itself is unchanged: ajv lists different issues through a `$ref`.
 *
 * Schemas registered under several names are written out under the first, and the others refer to
 * it. Copies are compared by serialised form, so resolving every reference gives back the registry.
 */
function componentSchemas(schemas) {
  const forms = new WeakMap()
  const names = new Map()

  function serialise(schema) {
    let form = forms.get(schema)
    if (form === undefined) {
      form = JSON.stringify(schema)
      forms.set(schema, form)
    }
    return form
  }

  function referenced(schema) {
    if (schema === null || typeof schema !== 'object') {
      return schema
    }
    const name = names.get(serialise(schema))
    return name === undefined
      ? mapSubschemas(schema, referenced)
      : { $ref: `${COMPONENT_PREFIX}${name}` }
  }

  for (const [name, schema] of Object.entries(schemas)) {
    const form = serialise(schema)
    if (!names.has(form)) {
      names.set(form, name)
    }
  }

  return Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => [
      name,
      names.get(serialise(schema)) === name
        ? mapSubschemas(schema, referenced)
        : referenced(schema),
    ]),
  )
}

module.exports = { COMPONENT_PREFIX, componentSchemas }
