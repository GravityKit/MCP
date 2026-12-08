/**
 * Two differences between what WordPress sends and what MCP clients expect.
 *
 * 1. Schema dialect. WordPress validates ability schemas as JSON Schema draft-04,
 *    where `exclusiveMinimum` / `exclusiveMaximum` are booleans that modify
 *    `minimum` / `maximum`. MCP clients validate tool schemas as draft 2020-12,
 *    where both are numbers. Anthropic's API rejects the whole tool over one
 *    boolean ("exclusiveMinimum must be number"), so GravityCharts' chart tools
 *    vanished from clients.
 *
 * 2. Empty objects. PHP encodes an empty array as `[]` even where the output
 *    schema says "object". WordPress 7.2's run route fixes this on the site
 *    (wp_prepare_json_value_for_client); sites on 6.9 to 7.1 still send `[]`.
 *    A tool that publishes an outputSchema must return matching
 *    structuredContent, so an `[]` result for an object schema breaks the call.
 */

/** Keywords whose value is one subschema. */
const SUBSCHEMA_KEYS = ['items', 'additionalProperties', 'not', 'contains', 'propertyNames', 'additionalItems'];

/** Keywords whose value is a list of subschemas. */
const SUBSCHEMA_LIST_KEYS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];

/** Keywords whose value maps a name to a subschema. */
const SUBSCHEMA_MAP_KEYS = ['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas'];

/**
 * Rewrite draft-04 boolean `exclusiveMinimum` / `exclusiveMaximum` to the
 * numeric form, at every depth. Returns a fresh schema; never mutates the input.
 *
 * - `{ minimum: 0, exclusiveMinimum: true }` becomes `{ exclusiveMinimum: 0 }`.
 * - `{ minimum: 0, exclusiveMinimum: false }` becomes `{ minimum: 0 }`.
 * - A boolean with no bound beside it means nothing, so it is dropped.
 *
 * @param {unknown} schema
 * @returns {unknown}
 */
export function upgradeExclusiveBounds(schema) {
  if (Array.isArray(schema)) return schema.map(upgradeExclusiveBounds);
  if (!schema || typeof schema !== 'object') return schema;

  const out = { ...schema };

  for (const [exclusiveKey, boundKey] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']]) {
    if (typeof out[exclusiveKey] !== 'boolean') continue;

    const hasBound = typeof out[boundKey] === 'number';
    if (out[exclusiveKey] && hasBound) {
      out[exclusiveKey] = out[boundKey];
      delete out[boundKey];
    } else {
      delete out[exclusiveKey];
    }
  }

  for (const key of SUBSCHEMA_KEYS) {
    if (out[key] && typeof out[key] === 'object') out[key] = upgradeExclusiveBounds(out[key]);
  }
  for (const key of SUBSCHEMA_LIST_KEYS) {
    if (Array.isArray(out[key])) out[key] = out[key].map(upgradeExclusiveBounds);
  }
  for (const key of SUBSCHEMA_MAP_KEYS) {
    if (out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = Object.fromEntries(Object.entries(out[key]).map(([name, sub]) => [name, upgradeExclusiveBounds(sub)]));
    }
  }

  return out;
}

/**
 * The types a schema allows, as a list. Empty when it names none.
 *
 * @param {object} schema
 * @returns {string[]}
 */
function typesOf(schema) {
  if (Array.isArray(schema?.type)) return schema.type;
  return typeof schema?.type === 'string' ? [schema.type] : [];
}

/**
 * Turn `[]` into `{}` wherever the schema says "object" and not "array", at
 * every depth, the way WordPress 7.2's wp_prepare_json_value_for_client() does.
 * Filled values, scalars, and anything the schema does not describe come back
 * unchanged. Nothing is validated or filled in. Returns fresh containers.
 *
 * For `anyOf` / `oneOf`, an empty or list value takes an array branch when one
 * exists (it stays `[]`); otherwise the first branch whose type fits.
 *
 * @param {unknown} value  The ability's result.
 * @param {unknown} schema The ability's output schema.
 * @returns {unknown}
 */
export function prepareForOutputSchema(value, schema) {
  if (!schema || typeof schema !== 'object' || value === null || typeof value !== 'object') return value;

  for (const keyword of ['anyOf', 'oneOf']) {
    if (!Array.isArray(schema[keyword])) continue;

    const branches = schema[keyword]
      .filter((branch) => branch && typeof branch === 'object')
      .map((branch) => (branch.type === undefined && schema.type !== undefined ? { ...branch, type: schema.type } : branch));
    const wantsArray = Array.isArray(value);
    const branch = branches.find((b) => typesOf(b).includes(wantsArray ? 'array' : 'object'))
      ?? (wantsArray && value.length === 0 ? branches.find((b) => typesOf(b).includes('object')) : undefined);

    if (branch) return prepareForOutputSchema(value, { ...schema, [keyword]: undefined, ...branch });
  }

  const types = typesOf(schema);
  const allowsObject = types.includes('object');
  const allowsArray = types.includes('array');

  if (Array.isArray(value)) {
    if (value.length === 0 && allowsObject && !allowsArray) return {};
    if (allowsArray && schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
      return value.map((item) => prepareForOutputSchema(item, schema.items));
    }
    return value;
  }

  if (!allowsObject) return value;

  const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties : {};
  const additional = schema.additionalProperties && typeof schema.additionalProperties === 'object' ? schema.additionalProperties : null;
  const out = {};

  for (const [key, child] of Object.entries(value)) {
    const childSchema = properties[key] ?? additional;
    out[key] = childSchema ? prepareForOutputSchema(child, childSchema) : child;
  }

  return out;
}
