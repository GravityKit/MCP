/**
 * The schema rule Foundation's catalog publishes (Foundation `Json::schema_2020_12()`, GKFOUND-188),
 * applied here too, so a connection that reads WordPress core's catalog gets the same tool schema
 * as one that reads Foundation's.
 *
 * The rule: publish only the limits WordPress enforces. A client that refuses a value WordPress
 * accepts breaks a call that would have worked; a client that accepts a value WordPress refuses
 * gets WordPress's error back, as it does today. So a published schema may be looser than
 * WordPress, never stricter.
 *
 * Cases are copied from Foundation's tests/Unit/Abilities/JsonSchemaTest.php, with the JSON a PHP
 * array arrives as. One difference is deliberate and tested last: a numeric exclusiveMinimum with
 * no minimum is kept, because it is exactly what Foundation's catalog publishes for WordPress's
 * `minimum: 0, exclusiveMinimum: true`, and a schema converted twice must not lose its bound.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toDraft2020Schema } from '../src/abilities/schema-shape.js';
import { loadAbilitiesAsTools, FOUNDATION_CATALOG_ROUTE } from '../src/abilities/loader.js';

const publish = (schema) => toDraft2020Schema(schema);

test('the GravityCharts goal bound is published as the number 2020-12 needs, and oneOf stays', () => {
  const schema = {
    type: 'object',
    properties: { goal: { oneOf: [{ type: 'null' }, { type: 'number', minimum: 0, exclusiveMinimum: true }], default: null } },
  };

  assert.deepEqual(publish(schema), {
    type: 'object',
    properties: { goal: { oneOf: [{ type: 'null' }, { type: 'number', exclusiveMinimum: 0 }], default: null } },
  });
});

test('each bound is published the way WordPress enforces it', () => {
  const cases = [
    [{ minimum: 1, exclusiveMinimum: true }, { exclusiveMinimum: 1 }],
    [{ maximum: 10, exclusiveMaximum: true }, { exclusiveMaximum: 10 }],
    [{ minimum: 1, exclusiveMinimum: false }, { minimum: 1 }],
    [{ minimum: 0, maximum: 10, exclusiveMinimum: true, exclusiveMaximum: true }, { exclusiveMinimum: 0, exclusiveMaximum: 10 }],
    [{ minimum: 0, exclusiveMinimum: 0 }, { minimum: 0 }],
    [{ minimum: 1, exclusiveMinimum: 5 }, { exclusiveMinimum: 1 }],
    [{ exclusiveMinimum: true }, {}],
    [{ minimum: '2', maximum: '9.5' }, { minimum: 2, maximum: 9.5 }],
  ];

  for (const [bounds, published] of cases) {
    assert.deepEqual(publish({ type: 'number', ...bounds }), { type: 'number', ...published }, JSON.stringify(bounds));
  }
});

test('required: true on properties moves into the object required list only when it has none', () => {
  assert.deepEqual(
    publish({ type: 'object', properties: { a: { type: 'string', required: true }, b: { type: 'string', required: false } } }),
    { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] },
  );
  assert.deepEqual(
    publish({ type: 'object', required: ['b'], properties: { a: { type: 'string', required: true }, b: { type: 'string' } } }),
    { type: 'object', required: ['b'], properties: { a: { type: 'string' }, b: { type: 'string' } } },
  );
  assert.deepEqual(publish({ type: 'object', required: true }), { type: 'object' });
  assert.deepEqual(publish({ type: 'object', required: ['a', 'a', 0] }), { type: 'object', required: ['a', '0'] });
});

test('items given as a list, and additionalItems, are left out', () => {
  assert.deepEqual(publish({ type: 'array', items: [{ type: 'string' }, { type: 'integer' }], additionalItems: false }), { type: 'array' });
});

test('an empty PHP array is {} where a schema or a map of schemas goes', () => {
  assert.deepEqual(
    publish({ type: 'object', properties: [], patternProperties: [], additionalProperties: [] }),
    { type: 'object', properties: {}, patternProperties: {}, additionalProperties: {} },
  );
  assert.deepEqual(publish({ type: 'array', items: [] }), { type: 'array', items: {} });
});

test('an object default of [] is {}, and an array default stays []', () => {
  assert.deepEqual(publish({ type: 'object', default: [] }), { type: 'object', default: {} });
  assert.deepEqual(publish({ type: 'array', default: [] }), { type: 'array', default: [] });
});

test('keys only WordPress reads are left out, and property names that look like keywords are kept', () => {
  assert.deepEqual(
    publish({
      $schema: 'http://json-schema.org/draft-04/schema#',
      type: 'string',
      sanitize_callback: 'sanitize_text_field',
      validate_callback: 'rest_validate_request_arg',
      arg_options: { sanitize_callback: 'absint' },
    }),
    { type: 'string' },
  );

  const named = {
    type: 'object',
    properties: {
      context: { type: 'string' },
      $schema: { type: 'string' },
      sanitize_callback: { type: 'string' },
      exclusiveMinimum: { type: 'boolean' },
      required: { type: 'boolean' },
    },
  };
  assert.deepEqual(publish(named), named);
});

test('values under enum and examples stay as they are', () => {
  const schema = { type: 'object', enum: [{ exclusiveMinimum: true }], examples: [{ items: [] }] };
  assert.deepEqual(publish(schema), schema);
});

test('every keyword WordPress checks is kept, with annotations that limit nothing', () => {
  const schema = {
    title: 'Settings',
    description: 'The settings.',
    $comment: 'For tests.',
    type: 'object',
    properties: {
      email: {
        type: 'string', format: 'uuid', pattern: '@', minLength: 3, maxLength: 99, enum: ['a@b.co'],
        deprecated: true, readOnly: false, writeOnly: false, examples: ['a@b.co'],
      },
      size: { type: ['integer', 'null'], minimum: 1, maximum: 10, multipleOf: 2 },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, uniqueItems: true },
      mode: { anyOf: [{ type: 'string' }, { type: 'boolean' }], oneOf: [{ type: 'string' }, { type: 'boolean' }] },
    },
    patternProperties: { '^x-': { type: 'string' } },
    additionalProperties: false,
    minProperties: 1,
    maxProperties: 9,
    required: ['email'],
  };

  assert.deepEqual(publish(schema), schema);
});

test('keywords WordPress does not check are left out', () => {
  const unchecked = {
    const: 'a',
    not: { type: 'null' },
    allOf: [{ type: 'string' }],
    if: { type: 'string' },
    then: { minLength: 1 },
    else: { type: 'null' },
    contains: { type: 'string' },
    propertyNames: { pattern: '^a' },
    dependentRequired: { a: ['b'] },
    dependentSchemas: { a: { required: ['b'] } },
    $ref: '#/$defs/a',
    $defs: { a: { type: 'string' } },
    definitions: { a: { type: 'string' } },
    $id: 'https://example.com/a',
    prefixItems: [{ type: 'string' }],
    unevaluatedProperties: false,
    nullable: true,
  };

  assert.deepEqual(publish({ type: 'object', ...unchecked }), { type: 'object' });
});

test('an empty enum is left out, a keyed enum becomes a list, and an empty anyOf or oneOf still refuses every value', () => {
  assert.deepEqual(publish({ type: 'string', enum: [] }), { type: 'string' });
  assert.deepEqual(publish({ type: 'string', enum: { a: 'x', b: 'y' } }), { type: 'string', enum: ['x', 'y'] });
  assert.deepEqual(publish({ type: 'object', anyOf: [] }), { type: 'object', anyOf: [false] });
  assert.deepEqual(publish({ type: 'object', oneOf: [] }), { type: 'object', oneOf: [false] });
  assert.deepEqual(publish({ type: 'object', allOf: [] }), { type: 'object' });
});

test('counts given as strings are numbers, and values no client could read are left out', () => {
  assert.deepEqual(publish({ type: 'string', minLength: '2', maxLength: 10.0 }), { type: 'string', minLength: 2, maxLength: 10 });
  assert.deepEqual(publish({ type: 'number', multipleOf: '0.5' }), { type: 'number', multipleOf: 0.5 });
  assert.deepEqual(publish({ type: 'array', maxItems: 1e19 }), { type: 'array' });
  assert.deepEqual(publish({ type: 'string', description: null, minLength: null, default: null }), { type: 'string', default: null });
  assert.deepEqual(publish({ type: 'string', minLength: -1, maxLength: 2.5, pattern: ['x'], title: ['x'], not: 'string' }), { type: 'string' });
  assert.deepEqual(publish({ type: 'number', multipleOf: 0, minimum: 'low' }), { type: 'number' });
});

test('type is left out when WordPress does not know every name in it, with the limits it then skips', () => {
  assert.deepEqual(publish({ type: ['string', 'text'], minLength: 3, enum: ['abc', 5] }), { enum: ['abc', 5] });
  assert.deepEqual(publish({ type: [], description: 'Nothing.' }), { description: 'Nothing.' });
  assert.deepEqual(
    publish({ format: 'hex-color', enum: ['a@b.co'], minLength: 3, properties: { a: { type: 'string', required: true } }, required: ['a'] }),
    { format: 'hex-color', enum: ['a@b.co'] },
  );
});

test('a schema with no type is checked under the type of its anyOf branches, and a branch under its schema type', () => {
  assert.deepEqual(
    publish({ anyOf: [{ type: 'string' }, { type: 'integer' }], minLength: 2 }),
    { anyOf: [{ type: 'string' }, { type: 'integer' }], minLength: 2 },
  );
  assert.deepEqual(publish({ anyOf: [{ type: 'string' }, { minLength: 1 }], maxLength: 5 }), { anyOf: [{ type: 'string' }, {}] });
  assert.deepEqual(
    publish({ type: 'string', oneOf: [{ minLength: 2 }, { maxLength: 0 }] }),
    { type: 'string', oneOf: [{ minLength: 2 }, { maxLength: 0 }] },
  );
});

test('oneOf is published as anyOf when a branch changed or has a format, and left out when anyOf is there', () => {
  const changed = { oneOf: [{ type: 'number', multipleOf: 0 }, { type: 'integer' }] };

  assert.deepEqual(publish(changed), { anyOf: [{ type: 'number' }, { type: 'integer' }] });
  assert.deepEqual(publish({ anyOf: [{ type: 'number' }], ...changed }), { anyOf: [{ type: 'number' }] });
  assert.deepEqual(publish({ oneOf: [{ type: 'string' }, { type: 'integer' }] }), { oneOf: [{ type: 'string' }, { type: 'integer' }] });

  assert.deepEqual(
    publish({ oneOf: [{ type: 'string', format: 'date-time' }, { type: 'string', enum: ['now', 'today'] }] }),
    { anyOf: [{ type: 'string' }, { type: 'string', enum: ['now', 'today'] }] },
  );
  assert.deepEqual(
    publish({ oneOf: [{ type: 'string', format: 'hex-color' }, { type: 'string', enum: ['transparent'] }] }),
    { anyOf: [{ type: 'string', format: 'hex-color' }, { type: 'string', enum: ['transparent'] }] },
  );
  assert.ok('anyOf' in publish({ oneOf: [{ type: 'object', properties: { id: { type: 'string', format: 'uuid' } } }, { type: 'string' }] }));

  // A property named "format" is not a format.
  assert.ok('oneOf' in publish({ oneOf: [{ type: 'object', properties: { format: { type: 'string' } } }, { type: 'string' }] }));
});

test('false is true where WordPress accepts every value against it, and additionalProperties: false is kept', () => {
  assert.deepEqual(
    publish({ type: 'object', properties: { a: false }, patternProperties: { '^x': false }, additionalProperties: false }),
    { type: 'object', properties: { a: true }, patternProperties: { '^x': true }, additionalProperties: false },
  );
  assert.deepEqual(publish({ type: 'array', items: false }), { type: 'array', items: true });
});

test('only the formats WordPress checks at least as strictly as clients are published', () => {
  for (const format of ['hex-color', 'ip', 'uuid']) {
    assert.deepEqual(publish({ type: 'string', format }), { type: 'string', format });
  }
  for (const format of ['date-time', 'email', 'uri', 'date', 'text-field']) {
    assert.deepEqual(publish({ type: 'string', format, description: 'A value.' }), { type: 'string', description: 'A value.' }, format);
  }
});

// Not in Foundation: the one place this rule differs, so a schema converted twice keeps its bound.
test('a schema Foundation already published comes back unchanged, numeric exclusive bounds included', () => {
  const foundationPublished = [
    { type: 'object', properties: { goal: { oneOf: [{ type: 'null' }, { type: 'number', exclusiveMinimum: 0 }], default: null } } },
    { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10 },
    { type: 'object', anyOf: [false] },
    { type: 'object', oneOf: [false] },
    { anyOf: [{ type: 'number' }, { type: 'integer' }] },
    { type: 'object', properties: { a: true }, required: ['a'], additionalProperties: false },
  ];

  for (const schema of foundationPublished) {
    assert.deepEqual(publish(schema), schema, JSON.stringify(schema));
  }
});

test('converting twice gives the same schema as converting once', () => {
  const wordpressStyle = {
    $schema: 'http://json-schema.org/draft-04/schema#',
    type: 'object',
    properties: {
      goal: { type: 'number', minimum: 0, exclusiveMinimum: true, required: true },
      when: { type: 'string', format: 'date-time' },
      pair: { type: 'array', items: [{ type: 'string' }, { type: 'integer' }] },
      kind: { oneOf: [{ type: 'string', const: 'a' }, { type: 'integer' }] },
      empty: { type: 'object', anyOf: [] },
    },
  };
  const once = publish(wordpressStyle);

  assert.deepEqual(publish(once), once);
});

test('an ability result is prepared against the schema the ability registered, so a const still picks the branch', async () => {
  const outputSchema = {
    type: 'object',
    oneOf: [
      { properties: { kind: { type: 'string', const: 'board' }, settings: { type: 'object' } } },
      { properties: { kind: { type: 'string', const: 'list' }, settings: { type: 'array' } } },
    ],
  };
  const catalog = [{
    name: 'gk-test/thing-get',
    input_schema: { type: 'object', properties: {} },
    output_schema: outputSchema,
    meta: { gk_registered_by: 'gravitykit', mcp_tool_name: 'gt_thing_get', annotations: { readonly: true } },
  }];
  const wpClient = {
    baseUrl: 'https://test.invalid',
    httpClient: {
      request: async (config) => {
        if (config.url === FOUNDATION_CATALOG_ROUTE) {
          const err = new Error('Request failed with status code 404');
          err.response = { status: 404 };
          throw err;
        }
        if (typeof config.url === 'string' && config.url.endsWith('/run')) {
          return { data: { kind: 'board', settings: [] }, headers: {} };
        }
        return { data: catalog, headers: {} };
      },
    },
  };

  const { handlers, definitions } = await loadAbilitiesAsTools(wpClient);

  assert.equal(definitions[0].name, 'gt_thing_get');
  assert.deepEqual(await handlers.gt_thing_get({}), { kind: 'board', settings: {} });
});
