/**
 * Two differences between what WordPress sends and what MCP clients expect.
 *
 * 1. Schema dialect. WordPress validates ability input as JSON Schema draft-04, by its own reading
 *    (rest_validate_value_from_schema): `exclusiveMinimum: true` next to `minimum`, `required: true`
 *    on a property, and only some keywords. MCP clients load tool schemas as draft 2020-12 and refuse
 *    a whole tool over one keyword they cannot read ("exclusiveMinimum must be number"), which made
 *    GravityCharts' chart tools vanish from Claude. toDraft2020Schema() publishes only the limits
 *    WordPress enforces, in 2020-12 form: the rule Foundation's catalog uses
 *    (`Json::schema_2020_12()`, GKFOUND-188), so a connection reading WordPress core's catalog gets
 *    the same schema as one reading Foundation's.
 *
 * 2. Empty objects. PHP encodes an empty array as `[]` even where the output
 *    schema says "object". WordPress 7.2's run route fixes this on the site
 *    (wp_prepare_json_value_for_client); sites on 6.9 to 7.1 still send `[]`.
 *    A tool that publishes an outputSchema must return matching
 *    structuredContent, so an `[]` result for an object schema breaks the call.
 */

// Keywords whose value is one schema. Tuple `items` (a list) is left out in convertSchema().
const SCHEMA_KEYWORDS = ['items', 'additionalProperties'];
// Keywords whose value maps names to schemas.
const SCHEMA_MAP_KEYWORDS = ['properties', 'patternProperties'];
// Keywords whose value is a list of schemas.
const SCHEMA_LIST_KEYWORDS = ['anyOf', 'oneOf'];
// Keywords whose value is a count: a whole number, 0 or more.
const COUNT_KEYWORDS = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'];
// Keywords whose value is a string.
const STRING_KEYWORDS = ['title', 'description', 'pattern', 'format', '$comment'];
// Keywords whose value is true or false.
const BOOLEAN_KEYWORDS = ['uniqueItems', 'deprecated', 'readOnly', 'writeOnly'];
// Keywords WordPress checks only under a type it knows, such as minLength for a string.
const TYPE_KEYWORDS = [
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'properties', 'patternProperties', 'additionalProperties',
  'required', 'minProperties', 'maxProperties',
];
// Keys only WordPress reads. `$schema` names draft-04, which would make a client apply the wrong rules.
const SERVER_ONLY_KEYS = ['$schema', 'sanitize_callback', 'validate_callback', 'arg_options'];
// The names `type` can use.
const TYPES = ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'];
// Each bound and the keyword that makes it exclusive.
const BOUNDS = { minimum: 'exclusiveMinimum', maximum: 'exclusiveMaximum' };
const EXCLUSIVE_TO_BOUND = { exclusiveMinimum: 'minimum', exclusiveMaximum: 'maximum' };
// The formats WordPress checks at least as strictly as clients do. The MCP SDK checks `uri`,
// `date-time` and `email` more strictly than WordPress, so publishing them refuses values it accepts.
const CLIENT_FORMATS = ['hex-color', 'ip', 'uuid'];
// PHP's is_numeric() for strings.
const NUMERIC_STRING = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/;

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
 * Whether a JSON value is a PHP array: a list or an object.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPhpArray(value) {
  return value !== null && typeof value === 'object';
}

/**
 * The values of a PHP array that arrived as a list or an object.
 *
 * @param {object|Array} value
 * @returns {Array}
 */
function phpValues(value) {
  return Array.isArray(value) ? value : Object.values(value);
}

/**
 * PHP's truthiness, which WordPress uses for `exclusiveMinimum` and the boolean keywords.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function phpTruthy(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}

/**
 * A number the way WordPress compares one, numeric strings included; null when it is not a finite number.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function toNumber(value) {
  const number = typeof value === 'string' && NUMERIC_STRING.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/**
 * A count, such as minLength: a whole number, 0 or more; null otherwise.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function toCount(value) {
  const number = toNumber(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * Whether a type is a name WordPress knows, or a non-empty list of only such names.
 *
 * @param {unknown} type
 * @returns {boolean}
 */
function isKnownType(type) {
  const names = Array.isArray(type) ? type : [type];
  return names.length > 0 && names.every((name) => typeof name === 'string' && TYPES.includes(name));
}

/**
 * Whether WordPress checks a schema's type keywords, such as minLength. It checks them only under a
 * type it knows; a schema with no type takes the type of the anyOf or oneOf branch a value
 * matches, so then every branch needs a type WordPress knows.
 *
 * @param {object}  node The schema, in WordPress's form.
 * @param {unknown} type Its type, or for a branch with none, the type of the schema it is in.
 * @returns {boolean}
 */
function checksTypeKeywords(node, type) {
  if (type !== undefined && type !== null) return isKnownType(type);

  const branches = SCHEMA_LIST_KEYWORDS.flatMap((keyword) => (isPhpArray(node[keyword]) ? phpValues(node[keyword]) : []));
  return branches.length > 0 && branches.every((branch) => isPlainObject(branch) && isKnownType(branch.type));
}

/**
 * Whether a published schema, or any schema inside it, has a `format`.
 *
 * @param {unknown} schema A published schema, or a list of them.
 * @returns {boolean}
 */
function publishesFormat(schema) {
  if (Array.isArray(schema)) return schema.some(publishesFormat);
  if (!isPlainObject(schema)) return false;
  if ('format' in schema) return true;

  return SCHEMA_KEYWORDS.some((keyword) => publishesFormat(schema[keyword]))
    || SCHEMA_MAP_KEYWORDS.some((keyword) => isPlainObject(schema[keyword]) && Object.values(schema[keyword]).some(publishesFormat))
    || SCHEMA_LIST_KEYWORDS.some((keyword) => publishesFormat(schema[keyword]));
}

/**
 * The walk's state: how many changes made the published schema differ from what WordPress enforces.
 * A branch that changed can match a value its WordPress form refuses, which decides oneOf.
 */
class Walk {
  constructor() {
    this.changes = 0;
  }

  change() {
    this.changes += 1;
  }
}

/**
 * Convert a schema inside a list or a map, where an empty schema keeps an invalid one's place.
 */
function convertChild(value, walk, isProperty = false, inheritedType = undefined) {
  const schema = convertSubschema(value, walk, isProperty, inheritedType);
  if (schema !== null) return schema;

  walk.change();
  return {};
}

/**
 * Convert a value that should be a schema. WordPress reads `true` and `false` as schemas that
 * accept every value. Returns null when the value is not a schema.
 */
function convertSubschema(value, walk, isProperty = false, inheritedType = undefined) {
  if (typeof value === 'boolean') {
    if (!value) walk.change();
    return true;
  }

  // PHP sends an empty map as [].
  if (Array.isArray(value) && value.length === 0) return {};
  return isPlainObject(value) ? convertSchema(value, walk, isProperty, inheritedType) : null;
}

/**
 * Convert minimum or maximum, and the flag that makes it exclusive, the way WordPress reads them:
 * a bound only when `minimum` is set, exclusive when `exclusiveMinimum` is not empty.
 *
 * The one difference from Foundation: a numeric exclusive bound with no minimum is kept. It sets
 * no bound in WordPress, but it is exactly what Foundation's catalog publishes for WordPress's
 * `minimum: 0, exclusiveMinimum: true`, and this server cannot tell the two apart. Foundation warns
 * the product's developer about the WordPress form, and no product publishes it.
 *
 * @returns {object} The keyword to publish with its number, or nothing.
 */
function convertBound(node, bound, walk) {
  const flagKeyword = BOUNDS[bound];
  const limit = node[bound] ?? null;
  const flag = node[flagKeyword] ?? null;

  if (limit !== null) {
    const number = toNumber(limit);
    if (number === null) {
      walk.change();
      return {};
    }
    return { [phpTruthy(flag) ? flagKeyword : bound]: number };
  }

  const exclusive = typeof flag === 'boolean' ? null : toNumber(flag);
  if (exclusive !== null) return { [flagKeyword]: exclusive };

  if (flag !== null) walk.change();
  return {};
}

/**
 * Convert `required` the way WordPress reads it: a list on an object, or true or false on a
 * property (moved into its object's list by convertSchema()).
 *
 * @returns {string[]|null} The required names, or null when this schema has no list.
 */
function convertRequired(value, walk, isProperty) {
  if (typeof value === 'boolean') {
    if (value && !isProperty) walk.change();
    return null;
  }
  if (!isPhpArray(value)) {
    walk.change();
    return null;
  }

  const names = [];
  for (const name of phpValues(value)) {
    if (typeof name === 'string' || Number.isInteger(name)) names.push(String(name));
    else walk.change();
  }
  return [...new Set(names)];
}

/**
 * Convert one keyword's value. Returns undefined to leave the keyword out.
 */
function convertValue(keyword, value, walk, isProperty) {
  if (keyword === 'type') {
    if (isKnownType(value)) return typeof value === 'string' ? value : [...new Set(value)];
    walk.change();
    return undefined;
  }

  if (keyword === 'required') return convertRequired(value, walk, isProperty) ?? undefined;

  if (SCHEMA_KEYWORDS.includes(keyword)) {
    // WordPress reads additionalProperties: false as "no other properties".
    if (keyword === 'additionalProperties' && typeof value === 'boolean') return value;

    const schema = convertSubschema(value, walk);
    if (schema === null) walk.change();
    return schema ?? undefined;
  }

  if (SCHEMA_MAP_KEYWORDS.includes(keyword)) {
    if (!isPhpArray(value)) {
      walk.change();
      return undefined;
    }
    return Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, convertChild(sub, walk, keyword === 'properties')]));
  }

  if (COUNT_KEYWORDS.includes(keyword)) {
    const count = toCount(value);
    if (count === null) walk.change();
    return count ?? undefined;
  }

  if (keyword === 'multipleOf') {
    const number = toNumber(value);
    if (number === null || number <= 0) {
      walk.change();
      return undefined;
    }
    return number;
  }

  if (keyword === 'format' && !CLIENT_FORMATS.includes(value)) {
    walk.change();
    return undefined;
  }

  if (STRING_KEYWORDS.includes(keyword)) {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return String(value);
    walk.change();
    return undefined;
  }

  if (BOOLEAN_KEYWORDS.includes(keyword)) return phpTruthy(value);

  if (keyword === 'enum' || keyword === 'examples') {
    if (!isPhpArray(value)) {
      walk.change();
      return undefined;
    }
    const values = phpValues(value);
    // WordPress checks no value against an empty enum.
    return keyword === 'enum' && values.length === 0 ? undefined : values;
  }

  // A keyword WordPress does not check: const, not, allOf, $ref, if/then/else and the rest.
  walk.change();
  return undefined;
}

/**
 * Convert the branches of anyOf or oneOf. Returns null when the value is not a list.
 */
function convertBranches(value, walk, type) {
  if (!isPhpArray(value)) {
    walk.change();
    return null;
  }

  const list = phpValues(value);
  // WordPress refuses every value against an empty anyOf or oneOf; 2020-12 needs at least one schema.
  // A lone false is that published form, and stays as it is.
  if (list.length === 0 || (list.length === 1 && list[0] === false)) return [false];

  return list.map((branch) => convertChild(branch, walk, false, type));
}

/**
 * Convert one schema object and the schemas inside it.
 *
 * @param {object}  node          The schema, in WordPress's form.
 * @param {Walk}    walk          The walk's state.
 * @param {boolean} isProperty    Whether the node is a property under `properties`, where WordPress reads `required: true`.
 * @param {unknown} inheritedType For an anyOf or oneOf branch, the type of the schema it is in.
 * @returns {object}
 */
function convertSchema(node, walk, isProperty = false, inheritedType = undefined) {
  const out = {};
  const seenBounds = new Set();
  let skipped = false;

  // Like WordPress, a branch with no type of its own is checked with the type of its schema.
  const type = node.type ?? inheritedType;
  const checksType = checksTypeKeywords(node, type);

  for (const [key, value] of Object.entries(node)) {
    let keyword = key;

    if (keyword === 'default') {
      out.default = Array.isArray(value) || isPlainObject(value) ? prepareForOutputSchema(value, node) : value;
      continue;
    }

    // additionalItems only limits the items after a tuple, which WordPress does not check either.
    if (value === null || SERVER_ONLY_KEYS.includes(keyword) || keyword === 'additionalItems') continue;

    // A property's own `required: true` belongs to its object; see below.
    const isRequiredFlag = keyword === 'required' && typeof value === 'boolean';
    if (TYPE_KEYWORDS.includes(keyword) && !isRequiredFlag && !checksType) {
      skipped = true;
      continue;
    }

    if (SCHEMA_LIST_KEYWORDS.includes(keyword)) {
      const changesBefore = walk.changes;
      const branches = convertBranches(value, walk, type);

      // A branch that lost a limit can match a value its WordPress form refuses, and so can a branch
      // with a format, which many clients do not check. oneOf refuses a value that matches two
      // branches, so a client could refuse it; anyOf never does.
      const changedBranch = walk.changes > changesBefore;
      const formatBranch = branches !== null && publishesFormat(branches);

      if (keyword === 'oneOf' && (changedBranch || formatBranch)) {
        walk.change();
        if ('anyOf' in node) continue;
        keyword = 'anyOf';
      }

      if (branches !== null) out[keyword] = branches;
      continue;
    }

    const bound = keyword in BOUNDS ? keyword : EXCLUSIVE_TO_BOUND[keyword];
    if (bound) {
      if (!seenBounds.has(bound)) Object.assign(out, convertBound(node, bound, walk));
      seenBounds.add(bound);
      continue;
    }

    if (keyword === 'items' && Array.isArray(value) && value.length > 0) {
      walk.change();
      continue;
    }

    const converted = convertValue(keyword, value, walk, isProperty);
    if (converted !== undefined) out[keyword] = converted;
  }

  if (skipped) walk.change();

  // WordPress reads `required: true` on properties only when the object has no required list.
  const properties = checksType && isPhpArray(node.properties) ? Object.entries(node.properties) : [];
  const flagged = properties.filter(([, sub]) => isPlainObject(sub) && sub.required === true).map(([name]) => name);

  if (out.required === undefined && flagged.length) out.required = flagged;
  else if (out.required !== undefined && flagged.some((name) => !out.required.includes(name))) walk.change();

  return out;
}

/**
 * The schema in JSON Schema 2020-12 form, with only the limits WordPress enforces, as Foundation's
 * catalog publishes it (`Json::schema_2020_12()`). A published schema may accept a value WordPress
 * refuses (WordPress still refuses it and sends its error back), but never refuses a value
 * WordPress accepts. Returns a fresh schema; never mutates the input.
 *
 * - `{ minimum: 0, exclusiveMinimum: true }` becomes `{ exclusiveMinimum: 0 }`.
 * - `required: true` on a property moves into its object's `required` list, when it has none.
 * - Keywords WordPress does not check (`const`, `not`, `allOf`, `$ref`, a tuple `items` list and
 *   the rest), formats other than `hex-color`, `ip` and `uuid`, and a type name WordPress does
 *   not know (with the limits it then skips) are left out.
 * - `oneOf` becomes `anyOf` when a branch changed or has a format.
 * - `false` as a schema becomes `true`, except `additionalProperties: false`.
 *
 * Values under `enum`, `default` and `examples` are data and stay as they are, except an object
 * default of `[]`, which becomes `{}`.
 *
 * @param {unknown} schema
 * @returns {unknown}
 */
export function toDraft2020Schema(schema) {
  if (!isPlainObject(schema)) return schema;

  return convertSchema(schema, new Walk());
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
