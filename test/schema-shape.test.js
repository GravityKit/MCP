/**
 * Draft-04 bounds and empty objects between WordPress and MCP clients.
 *
 * WordPress validates ability schemas as draft-04 (boolean `exclusiveMinimum`);
 * MCP clients validate tool schemas as 2020-12 (numeric `exclusiveMinimum`), and
 * Anthropic's API rejected GravityCharts' chart tools over it. Sites before
 * WordPress 7.2 also send `[]` for an empty object result, which breaks a tool
 * that publishes an outputSchema.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toDraft2020Schema, prepareForOutputSchema } from '../src/abilities/schema-shape.js';
import { normalizeInputSchema, normalizeOutputSchema, loadAbilitiesAsTools, FOUNDATION_CATALOG_ROUTE } from '../src/abilities/loader.js';
import { abilityToolResult } from '../src/utils/compact.js';

// A goal field shaped like GravityCharts' Chart_Spec: `exclusiveMinimum: true` nested in a oneOf.
const chartInputSchema = {
  type: 'object',
  properties: {
    datasets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          goal: { oneOf: [{ type: 'null' }, { type: 'number', minimum: 0, exclusiveMinimum: true }] },
        },
      },
    },
    ratio: { type: 'number', maximum: 1, exclusiveMaximum: false },
  },
};

test('a boolean exclusiveMinimum becomes the numeric bound, at any depth', () => {
  const out = toDraft2020Schema(chartInputSchema);
  const goal = out.properties.datasets.items.properties.goal.oneOf[1];

  assert.deepEqual(goal, { type: 'number', exclusiveMinimum: 0 });
  assert.deepEqual(out.properties.ratio, { type: 'number', maximum: 1 });
});

test('the input schema is left unchanged', () => {
  const before = JSON.stringify(chartInputSchema);
  toDraft2020Schema(chartInputSchema);
  assert.equal(JSON.stringify(chartInputSchema), before);
});

test('a numeric exclusiveMinimum, and a boolean with no bound, are handled', () => {
  assert.deepEqual(toDraft2020Schema({ type: 'number', exclusiveMinimum: 3 }), { type: 'number', exclusiveMinimum: 3 });
  assert.deepEqual(toDraft2020Schema({ type: 'number', exclusiveMinimum: true }), { type: 'number' });
});

test('published input and output schemas have no boolean exclusive bound', () => {
  const input = normalizeInputSchema(chartInputSchema);
  const output = normalizeOutputSchema({ type: 'object', properties: { score: { type: 'number', minimum: 0, exclusiveMinimum: true } } });

  assert.deepEqual(input.properties.datasets.items.properties.goal.oneOf[1], { type: 'number', exclusiveMinimum: 0 });
  assert.deepEqual(output.properties.score, { type: 'number', exclusiveMinimum: 0 });
});

test('[] becomes {} where the schema says object, at the root, in properties and in list items', () => {
  const schema = {
    type: 'object',
    properties: {
      settings: { type: 'object' },
      items: { type: 'array', items: { type: 'object' } },
    },
  };

  assert.equal(JSON.stringify(prepareForOutputSchema([], { type: 'object' })), '{}');
  assert.equal(JSON.stringify(prepareForOutputSchema({ settings: [], items: [[]] }, schema)), '{"settings":{},"items":[{}]}');
});

test('[] stays [] where the schema allows an array, and other values pass through', () => {
  assert.deepEqual(prepareForOutputSchema([], { type: 'array' }), []);
  assert.deepEqual(prepareForOutputSchema([], { type: ['object', 'array'] }), []);
  assert.deepEqual(prepareForOutputSchema({ extra: [] }, { type: 'object' }), { extra: [] });
  assert.equal(prepareForOutputSchema('ok', { type: 'object' }), 'ok');
  assert.equal(prepareForOutputSchema(null, { type: 'object' }), null);
  assert.deepEqual(prepareForOutputSchema([], undefined), []);
});

test('anyOf and oneOf pick an array branch for a list, and an object branch for an empty value otherwise', () => {
  assert.deepEqual(prepareForOutputSchema([], { oneOf: [{ type: 'object' }, { type: 'array' }] }), []);
  assert.equal(JSON.stringify(prepareForOutputSchema([], { anyOf: [{ type: 'null' }, { type: 'object' }] })), '{}');
  assert.equal(
    JSON.stringify(prepareForOutputSchema({ meta: [] }, { anyOf: [{ type: 'object', properties: { meta: { type: 'object' } } }] })),
    '{"meta":{}}'
  );
});

test('additionalProperties applies to keys the schema does not name', () => {
  assert.equal(
    JSON.stringify(prepareForOutputSchema({ a: [], b: [] }, { type: 'object', additionalProperties: { type: 'object' } })),
    '{"a":{},"b":{}}'
  );
});

test('an ability tool returns {} for an empty object result, as WordPress 7.2 sends it', async () => {
  const catalog = [
    {
      name: 'gk-gravityview/view-settings-get',
      label: 'Get View settings',
      description: 'Settings of one View',
      input_schema: { type: 'object', properties: { id: { type: 'integer' } } },
      output_schema: { type: 'object', properties: { settings: { type: 'object' } } },
      meta: { gk_registered_by: 'gravitykit', mcp_tool_name: 'gv_view_settings_get', annotations: { readonly: true } },
    },
  ];
  const client = {
    baseUrl: 'https://test.invalid',
    httpClient: {
      request: async (config) => {
        if (config.url === FOUNDATION_CATALOG_ROUTE) {
          const err = new Error('Request failed with status code 404');
          err.response = { status: 404 };
          throw err;
        }
        if (typeof config.url === 'string' && config.url.endsWith('/run')) {
          return { data: { settings: [] }, headers: {} };
        }
        return { data: catalog, headers: {} };
      },
    },
  };

  const { handlers } = await loadAbilitiesAsTools(client);
  const result = await handlers.gv_view_settings_get({ id: 1 });

  assert.equal(JSON.stringify(result), '{"settings":{}}');
});

test('if/then/else and $defs, which WordPress does not check, are left out, and a property named exclusiveMinimum keeps its schema', () => {
  const out = toDraft2020Schema({
    type: 'object',
    properties: { exclusiveMinimum: { type: 'boolean' } },
    if: { properties: { mode: { const: 'goal' } } },
    then: { properties: { goal: { type: 'number', minimum: 0, exclusiveMinimum: true } } },
    $defs: { ratio: { type: 'number', maximum: 1, exclusiveMaximum: true } },
  });

  assert.deepEqual(out, { type: 'object', properties: { exclusiveMinimum: { type: 'boolean' } } });
});

test('a result with nothing to change comes back as the same object, and a changed one never mutates the original', () => {
  const schema = { type: 'object', properties: { settings: { type: 'object' }, rows: { type: 'array', items: { type: 'object' } } } };
  const unchanged = { settings: { a: 1 }, rows: [{ id: 1 }] };
  assert.equal(prepareForOutputSchema(unchanged, schema), unchanged);

  const original = { settings: [], rows: [{ id: 1 }, []] };
  const prepared = prepareForOutputSchema(original, schema);
  assert.equal(JSON.stringify(prepared), '{"settings":{},"rows":[{"id":1},{}]}');
  assert.equal(JSON.stringify(original), '{"settings":[],"rows":[{"id":1},[]]}');
  assert.equal(prepared.rows[0], original.rows[0]);
});

// Adversarial review (R1 + Codex), 2026-12-08.

test('a oneOf with object branches told apart by a const leaves a value that matches its own branch alone', () => {
  const schema = {
    type: 'object',
    oneOf: [
      { properties: { kind: { const: 'a' }, meta: { type: 'object' } } },
      { properties: { kind: { const: 'b' }, meta: { type: 'array' } } },
    ],
  };

  assert.deepEqual(prepareForOutputSchema({ kind: 'b', meta: [] }, schema), { kind: 'b', meta: [] });
  assert.equal(JSON.stringify(prepareForOutputSchema({ kind: 'a', meta: [] }, schema)), '{"kind":"a","meta":{}}');
});

test('an enum or required list picks the branch too', () => {
  const schema = {
    type: 'object',
    anyOf: [
      { required: ['rows'], properties: { rows: { type: 'array' } } },
      { properties: { mode: { enum: ['grid'] }, settings: { type: 'object' } } },
    ],
  };

  assert.equal(JSON.stringify(prepareForOutputSchema({ mode: 'grid', settings: [] }, schema)), '{"mode":"grid","settings":{}}');
});

test('branches that match the value and disagree leave it unchanged', () => {
  const schema = {
    oneOf: [
      { type: 'object', properties: { meta: { type: 'object' } } },
      { type: 'object', properties: { meta: { type: 'array' } } },
    ],
  };

  assert.deepEqual(prepareForOutputSchema({ meta: [] }, schema), { meta: [] });
});

test('a branch adds to the parent properties instead of replacing them', () => {
  const schema = {
    type: 'object',
    properties: { settings: { type: 'object' } },
    oneOf: [{ properties: { mode: { enum: ['a'] } } }],
  };

  assert.equal(JSON.stringify(prepareForOutputSchema({ settings: [], mode: 'a' }, schema)), '{"settings":{},"mode":"a"}');
});

test('a key named like an Object.prototype member still gets additionalProperties', () => {
  const schema = { type: 'object', additionalProperties: { type: 'object' } };

  assert.equal(JSON.stringify(prepareForOutputSchema({ constructor: [], toString: [] }, schema)), '{"constructor":{},"toString":{}}');
});

test('values inside enum, default and examples are data, not schemas, and are never rewritten; const is left out', () => {
  const literal = { minimum: 0, exclusiveMinimum: true };
  const out = toDraft2020Schema({
    type: 'object',
    default: literal,
    const: literal,
    enum: [literal],
    examples: [literal],
  });

  assert.deepEqual(out.default, literal);
  assert.equal('const' in out, false);
  assert.deepEqual(out.enum, [literal]);
  assert.deepEqual(out.examples, [literal]);
});

test('a boolean subschema in a properties map is published as true, which WordPress reads it as, even when the property is named exclusiveMinimum', () => {
  const out = toDraft2020Schema({ type: 'object', properties: { exclusiveMinimum: false, exclusiveMaximum: true } });

  assert.deepEqual(out.properties, { exclusiveMinimum: true, exclusiveMaximum: true });
});

test('bounds are rewritten in patternProperties, and tuple items, not and allOf, which WordPress does not check, are left out', () => {
  const bound = { type: 'number', minimum: 1, exclusiveMinimum: true };
  const out = toDraft2020Schema({
    type: 'object',
    items: [bound],
    patternProperties: { '^n_': bound },
    not: bound,
    allOf: [bound],
  });

  assert.deepEqual(out, { type: 'object', patternProperties: { '^n_': { type: 'number', exclusiveMinimum: 1 } } });
});

test('an input schema sent as a list of descriptors gets numeric bounds too', () => {
  const out = normalizeInputSchema([{ name: 'goal', type: 'number', minimum: 0, exclusiveMinimum: true }]);

  assert.equal(out.properties.goal.exclusiveMinimum, 0);
  assert.equal(out.properties.goal.minimum, undefined);
});

/**
 * Load one ability-generated tool whose /run route returns `runResult`.
 *
 * @param {unknown} outputSchema The ability's output_schema as the site sends it.
 * @param {unknown} runResult    What the site's /run route returns.
 * @returns {Promise<Function>} The tool's handler.
 */
async function loadSettingsTool(outputSchema, runResult) {
  const catalog = [
    {
      name: 'gk-gravityview/view-settings-get',
      label: 'Get View settings',
      description: 'Settings of one View',
      input_schema: { type: 'object', properties: { id: { type: 'integer' } } },
      output_schema: outputSchema,
      meta: { gk_registered_by: 'gravitykit', mcp_tool_name: 'gv_view_settings_get', annotations: { readonly: true } },
    },
  ];
  const client = {
    baseUrl: 'https://test.invalid',
    httpClient: {
      request: async (config) => {
        if (config.url === FOUNDATION_CATALOG_ROUTE) {
          const err = new Error('Request failed with status code 404');
          err.response = { status: 404 };
          throw err;
        }
        if (typeof config.url === 'string' && config.url.endsWith('/run')) return { data: runResult, headers: {} };
        return { data: catalog, headers: {} };
      },
    },
  };

  const { handlers } = await loadAbilitiesAsTools(client);
  return handlers.gv_view_settings_get;
}

test('a tool with no output schema (WordPress sends []) returns [] unchanged', async () => {
  const handler = await loadSettingsTool([], []);

  assert.deepEqual(await handler({ id: 1 }), []);
});

test('a result is prepared against the registered output schema, so a const still picks the oneOf branch', async () => {
  const outputSchema = {
    type: 'object',
    oneOf: [
      { properties: { kind: { type: 'string', const: 'board' }, settings: { type: 'object' } } },
      { properties: { kind: { type: 'string', const: 'list' }, settings: { type: 'array' } } },
    ],
  };
  const handler = await loadSettingsTool(outputSchema, { kind: 'board', settings: [] });

  assert.deepEqual(await handler({ id: 1 }), { kind: 'board', settings: {} });
});

test('the converted result reaches the client as structuredContent {settings: {}}', async () => {
  const handler = await loadSettingsTool({ type: 'object', properties: { settings: { type: 'object' } } }, { settings: [] });
  const envelope = abilityToolResult(await handler({ id: 1 }), {});

  assert.equal(JSON.stringify(envelope.structuredContent), '{"settings":{}}');
  assert.equal(envelope.content[0].text, '{"settings":{}}');
});

// Fable review, 2026-12-08.

test('patternProperties applies to the keys it matches, before additionalProperties', () => {
  const schema = {
    type: 'object',
    patternProperties: { '^f_': { type: 'object' } },
    additionalProperties: { type: 'array' },
  };

  assert.equal(JSON.stringify(prepareForOutputSchema({ f_1: [], other: [] }, schema)), '{"f_1":{},"other":[]}');
});

test('an enum alone can pick the branch', () => {
  const schema = {
    type: 'object',
    oneOf: [
      { properties: { mode: { enum: ['grid'] }, settings: { type: 'object' } } },
      { properties: { mode: { enum: ['list'] }, settings: { type: 'array' } } },
    ],
  };

  assert.equal(JSON.stringify(prepareForOutputSchema({ mode: 'grid', settings: [] }, schema)), '{"mode":"grid","settings":{}}');
  assert.deepEqual(prepareForOutputSchema({ mode: 'list', settings: [] }, schema), { mode: 'list', settings: [] });
});

test('a property type alone can pick the branch', () => {
  const schema = {
    oneOf: [
      { type: 'object', properties: { meta: { type: 'string' }, settings: { type: 'object' } } },
      { type: 'object', properties: { meta: { type: 'integer' }, settings: { type: 'array' } } },
    ],
  };

  assert.equal(JSON.stringify(prepareForOutputSchema({ meta: 'x', settings: [] }, schema)), '{"meta":"x","settings":{}}');
});

test('a branch-level const or enum rules a branch out', () => {
  assert.equal(JSON.stringify(prepareForOutputSchema([], { oneOf: [{ type: 'array', const: ['x'] }, { type: 'object' }] })), '{}');
  assert.equal(JSON.stringify(prepareForOutputSchema([], { oneOf: [{ type: 'array', enum: [['x']] }, { type: 'object' }] })), '{}');
});

test('a value that matches no branch comes back unchanged', () => {
  const value = { a: [] };

  assert.equal(prepareForOutputSchema(value, { anyOf: [{ type: 'string' }, { type: 'integer' }] }), value);
});

test('bounds inside additionalProperties are rewritten', () => {
  const out = toDraft2020Schema({ type: 'object', additionalProperties: { type: 'number', minimum: 0, exclusiveMinimum: true } });

  assert.deepEqual(out.additionalProperties, { type: 'number', exclusiveMinimum: 0 });
});

test('a list-shaped input schema drops server-owned params', () => {
  const out = normalizeInputSchema([{ name: 'compact', type: 'boolean' }, { name: 'id', type: 'integer', required: true }]);

  assert.deepEqual(Object.keys(out.properties), ['id']);
  assert.deepEqual(out.required, ['id']);
});

test('WordPress-style required: true on a property moves into the parent required list when it has none', () => {
  const out = toDraft2020Schema({
    type: 'object',
    required: ['a'],
    properties: {
      a: { type: 'string' },
      b: { type: 'integer', required: true },
      c: { type: 'string', required: false },
      nested: { type: 'object', properties: { d: { type: 'string', required: true } } },
    },
  });

  // WordPress reads required: true only when the object has no required list, so b stays optional.
  assert.deepEqual(out.required, ['a']);
  assert.deepEqual(out.properties.b, { type: 'integer' });
  assert.deepEqual(out.properties.c, { type: 'string' });
  assert.deepEqual(out.properties.nested.required, ['d']);
  assert.deepEqual(out.properties.nested.properties.d, { type: 'string' });
});

test('a tuple items list and additionalItems, which WordPress does not check, are left out', () => {
  const out = toDraft2020Schema({
    type: 'array',
    items: [{ type: 'string' }, { type: 'number', minimum: 0, exclusiveMinimum: true }],
    additionalItems: { type: 'boolean' },
  });

  assert.deepEqual(out, { type: 'array' });
});

test('every published schema passes the 2020-12 metaschema', async () => {
  const { default: Ajv2020 } = await import('ajv/dist/2020.js');
  const ajv = new Ajv2020({ strict: false });
  const wordpressStyle = {
    type: 'object',
    properties: {
      goal: { type: 'number', minimum: 0, exclusiveMinimum: true, required: true },
      pair: { type: 'array', items: [{ type: 'string' }, { type: 'integer' }] },
    },
  };

  assert.equal(ajv.validateSchema(normalizeInputSchema(wordpressStyle)), true, JSON.stringify(ajv.errors));
  assert.equal(ajv.validateSchema(normalizeOutputSchema(wordpressStyle)), true, JSON.stringify(ajv.errors));
});
