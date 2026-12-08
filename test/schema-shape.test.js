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

import { upgradeExclusiveBounds, prepareForOutputSchema } from '../src/abilities/schema-shape.js';
import { normalizeInputSchema, normalizeOutputSchema, loadAbilitiesAsTools, FOUNDATION_CATALOG_ROUTE } from '../src/abilities/loader.js';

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
  const out = upgradeExclusiveBounds(chartInputSchema);
  const goal = out.properties.datasets.items.properties.goal.oneOf[1];

  assert.deepEqual(goal, { type: 'number', exclusiveMinimum: 0 });
  assert.deepEqual(out.properties.ratio, { type: 'number', maximum: 1 });
});

test('the input schema is left unchanged', () => {
  const before = JSON.stringify(chartInputSchema);
  upgradeExclusiveBounds(chartInputSchema);
  assert.equal(JSON.stringify(chartInputSchema), before);
});

test('a numeric exclusiveMinimum, and a boolean with no bound, are handled', () => {
  assert.deepEqual(upgradeExclusiveBounds({ type: 'number', exclusiveMinimum: 3 }), { type: 'number', exclusiveMinimum: 3 });
  assert.deepEqual(upgradeExclusiveBounds({ type: 'number', exclusiveMinimum: true }), { type: 'number' });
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

test('bounds inside if/then/else and $defs are rewritten too, and a property named exclusiveMinimum keeps its schema', () => {
  const out = upgradeExclusiveBounds({
    type: 'object',
    properties: { exclusiveMinimum: { type: 'boolean' } },
    if: { properties: { mode: { const: 'goal' } } },
    then: { properties: { goal: { type: 'number', minimum: 0, exclusiveMinimum: true } } },
    $defs: { ratio: { type: 'number', maximum: 1, exclusiveMaximum: true } },
  });

  assert.deepEqual(out.properties.exclusiveMinimum, { type: 'boolean' });
  assert.deepEqual(out.then.properties.goal, { type: 'number', exclusiveMinimum: 0 });
  assert.deepEqual(out.$defs.ratio, { type: 'number', exclusiveMaximum: 1 });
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
