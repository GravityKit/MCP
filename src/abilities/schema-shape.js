/**
 * Two differences between what WordPress sends and what MCP clients expect.
 *
 * 1. Schema dialect. WordPress validates ability schemas as JSON Schema draft-04,
 *    where `exclusiveMinimum` / `exclusiveMaximum` are booleans that modify
 *    `minimum` / `maximum`, and marks required properties with `required: true`.
 *    MCP clients validate tool schemas as draft 2020-12, where both bounds are
 *    numbers and `required` is a list on the parent. Anthropic's API rejects the whole tool over one
 *    boolean ("exclusiveMinimum must be number"), so GravityCharts' chart tools
 *    vanished from clients.
 *
 * 2. Empty objects. PHP encodes an empty array as `[]` even where the output
 *    schema says "object". WordPress 7.2's run route fixes this on the site
 *    (wp_prepare_json_value_for_client); sites on 6.9 to 7.1 still send `[]`.
 *    A tool that publishes an outputSchema must return matching
 *    structuredContent, so an `[]` result for an object schema breaks the call.
 */

// Keywords whose value is a map of name to subschema.
const SCHEMA_MAP_KEYWORDS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'];
// Keywords whose value is one subschema.
const SCHEMA_KEYWORDS = ['items', 'additionalItems', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'unevaluatedItems', 'unevaluatedProperties'];
// Keywords whose value is a list of subschemas.
const SCHEMA_LIST_KEYWORDS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];

/**
 * Whether a value is a plain object (not a list, not null).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Rewrite the draft-04 keywords WordPress uses into their draft 2020-12 form,
 * in the schema and every subschema. Returns a fresh schema; never mutates
 * the input.
 *
 * - `{ minimum: 0, exclusiveMinimum: true }` becomes `{ exclusiveMinimum: 0 }`;
 *   `false`, or a boolean with no bound beside it, is dropped. Same for maximum.
 * - `required: true` on a property (WordPress's style) moves into the parent's
 *   `required` list; `required: false` is dropped.
 * - A tuple `items: [...]` becomes `prefixItems`, and `additionalItems`
 *   becomes `items`.
 *
 * Only subschemas are visited: values under `enum`, `const`, `default` and
 * `examples` are data and stay as they are, and a boolean subschema in a
 * `properties` map (even one named `exclusiveMinimum`) is kept.
 *
 * @param {unknown} schema
 * @returns {unknown}
 */
export function toDraft2020Schema(schema) {
  if (!isPlainObject(schema)) return schema;

  const out = { ...schema };

  if (isPlainObject(out.properties)) {
    const flagged = Object.entries(out.properties)
      .filter(([, sub]) => isPlainObject(sub) && sub.required === true)
      .map(([name]) => name);
    if (flagged.length) out.required = [...new Set([...(Array.isArray(out.required) ? out.required : []), ...flagged])];
  }
  if (typeof out.required === 'boolean') delete out.required;

  if (Array.isArray(out.items)) {
    out.prefixItems = out.items;
    if ('additionalItems' in out) out.items = out.additionalItems;
    else delete out.items;
    delete out.additionalItems;
  }

  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    if (!isPlainObject(out[keyword])) continue;
    out[keyword] = Object.fromEntries(Object.entries(out[keyword]).map(([name, sub]) => [name, toDraft2020Schema(sub)]));
  }
  for (const keyword of SCHEMA_KEYWORDS) {
    if (isPlainObject(out[keyword])) out[keyword] = toDraft2020Schema(out[keyword]);
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    if (Array.isArray(out[keyword])) out[keyword] = out[keyword].map(toDraft2020Schema);
  }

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
 * Whether a value fits a JSON type name. An empty list fits "object" too,
 * because PHP sends an empty object as `[]`.
 *
 * @param {unknown} value
 * @param {string}  type
 * @returns {boolean}
 */
function fitsType(value, type) {
  switch (type) {
    case 'object': return isPlainObject(value) || (Array.isArray(value) && value.length === 0);
    case 'array': return Array.isArray(value);
    case 'null': return value === null;
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number';
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    default: return true;
  }
}

/**
 * Whether two JSON values are equal.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether a value could match a `anyOf` / `oneOf` branch, by the checks that
 * tell branches apart: the type, `required` keys, and each named property's
 * type, `const` and `enum`. Not a full validator; it only has to rule a
 * branch out.
 *
 * @param {unknown} value
 * @param {object}  branch The branch, with the parent's keywords merged in.
 * @returns {boolean}
 */
function couldMatch(value, branch) {
  const types = typesOf(branch);
  if (types.length && !types.some((type) => fitsType(value, type))) return false;
  if ('const' in branch && !sameJson(branch.const, value)) return false;
  if (Array.isArray(branch.enum) && !branch.enum.some((option) => sameJson(option, value))) return false;
  if (!isPlainObject(value)) return true;

  if (Array.isArray(branch.required) && branch.required.some((key) => !Object.hasOwn(value, key))) return false;

  const properties = isPlainObject(branch.properties) ? branch.properties : {};
  return Object.entries(properties).every(([key, sub]) => {
    if (!Object.hasOwn(value, key) || !isPlainObject(sub)) return true;
    const child = value[key];
    const childTypes = typesOf(sub);
    if (childTypes.length && !childTypes.some((type) => fitsType(child, type))) return false;
    if ('const' in sub && !sameJson(sub.const, child)) return false;
    return !Array.isArray(sub.enum) || sub.enum.some((option) => sameJson(option, child));
  });
}

/**
 * The `patternProperties` of a schema as [RegExp, subschema] pairs, in order.
 * A pattern JavaScript cannot compile is skipped.
 *
 * @param {unknown} map
 * @returns {Array<[RegExp, object]>}
 */
function patternSchemas(map) {
  if (!isPlainObject(map)) return [];

  return Object.entries(map).flatMap(([pattern, sub]) => {
    if (!isPlainObject(sub)) return [];
    try {
      return [[new RegExp(pattern, 'u'), sub]];
    } catch {
      return [];
    }
  });
}

/**
 * Turn `[]` into `{}` wherever the schema says "object" and not "array", at
 * every depth (properties, `patternProperties`, `additionalProperties`, list
 * items), the way WordPress 7.2's wp_prepare_json_value_for_client() does.
 * Filled values, scalars, and anything the schema does not describe come back
 * unchanged. Nothing is validated or filled in. Never mutates the input, and
 * returns the same object or list when nothing inside it changed, so a result
 * with no empty object (every result from a WordPress 7.2 site) costs one walk
 * and no copies.
 *
 * For `anyOf` / `oneOf`, each branch is merged with the parent schema, and the
 * branches the value could match are tried. When they all give the same
 * result, that result is used; when they disagree (an empty `[]` that fits both
 * an object and an array branch, or two object branches with different
 * shapes), the value is left as it is, which is what the site sent.
 *
 * @param {unknown} value  The ability's result.
 * @param {unknown} schema The ability's output schema.
 * @returns {unknown}
 */
export function prepareForOutputSchema(value, schema) {
  if (!isPlainObject(schema) || value === null || typeof value !== 'object') return value;

  for (const keyword of ['anyOf', 'oneOf']) {
    if (!Array.isArray(schema[keyword])) continue;

    const { [keyword]: list, ...rest } = schema;
    const candidates = list
      .filter(isPlainObject)
      .map((branch) => {
        const merged = { ...rest, ...branch };
        if (isPlainObject(rest.properties) && isPlainObject(branch.properties)) merged.properties = { ...rest.properties, ...branch.properties };
        return merged;
      })
      .filter((branch) => couldMatch(value, branch));

    if (!candidates.length) return value;

    const results = candidates.map((branch) => prepareForOutputSchema(value, branch));
    return results.every((result) => sameJson(result, results[0])) ? results[0] : value;
  }

  const types = typesOf(schema);
  const allowsObject = types.includes('object');
  const allowsArray = types.includes('array');

  if (Array.isArray(value)) {
    if (value.length === 0 && allowsObject && !allowsArray) return {};
    const itemSchema = allowsArray && isPlainObject(schema.items) ? schema.items : null;
    if (!itemSchema) return value;

    const items = value.map((item) => prepareForOutputSchema(item, itemSchema));
    const changed = items.some((item, index) => item !== value[index]);
    return changed ? items : value;
  }

  if (!allowsObject) return value;

  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const patterns = patternSchemas(schema.patternProperties);
  const additional = isPlainObject(schema.additionalProperties) ? schema.additionalProperties : null;
  let out = value;

  for (const [key, child] of Object.entries(value)) {
    const childSchema = Object.hasOwn(properties, key)
      ? properties[key]
      : patterns.find(([pattern]) => pattern.test(key))?.[1] ?? additional;
    const prepared = childSchema ? prepareForOutputSchema(child, childSchema) : child;
    if (prepared === child) continue;
    if (out === value) out = { ...value };
    out[key] = prepared;
  }

  return out;
}
