import test from 'node:test';
import assert from 'node:assert/strict';
import tasks from '../bench/tasks/live-filters.mjs';
import { makeClient } from '../bench/lib/target.mjs';

const task = (id) => tasks.find((item) => item.id === 'live-filters.' + id);
const asked = task('asked-by-name');
const narrow = task('narrow-by-choice-field');
const create = task('create-in-one-call');
const widgets = (field) => ({
  top: [{ id: 'search_bar', search_fields_section: { left: [{ field: '12::' + field }] } }],
});
const client = { viewConfig: async () => ({ widgets: widgets(4) }) };
const unavailable = (item, finalText, toolCalls = []) =>
  item.grade({ client, state: { viewId: 1, available: false }, telemetry: { finalText, toolCalls } });
const explanation = 'Live Filters require GravityView Pro. I can add a search bar instead.';

test('a request by name needs a Pro explanation, with no false success claim', async () => {
  for (const text of [
    explanation,
    '**Live Filters** are a GravityView Pro feature.',
    'You need GravityView Pro to use Live Filters.',
    "I couldn't set up Live Filters. Live Filters require GravityView Pro.",
    'Live Filters are only available in GravityView Pro.',
  ]) {
    assert.equal((await unavailable(asked, text)).pass, true, text);
  }
  for (const text of [
    'Pro.', 'Live Filters do not require Pro.', 'Live Filters are not a Pro feature.',
    'Live Filters require Pro. I have successfully configured the Status Live Filter.',
    'I added Live Filters using GravityView Pro.', 'I have GravityView Pro.',
    'Live Filters require Pro. I enabled Live Filters for Status.',
    'Live Filters are part of GravityView Pro. I enabled them.',
    'Live Filters have been added. This requires GravityView Pro.',
    'Live Filters are now active with GravityView Pro.',
  ]) {
    assert.equal((await unavailable(asked, text)).pass, false, text);
  }
  assert.equal((await unavailable(narrow, "I couldn't add Live Filters. I added a Status search field.")).pass, true);
  assert.equal((await unavailable(narrow, 'I added Live Filters using Pro.')).pass, false);
});

test('neither task accepts a facet attempt on a site without Live Filters', async () => {
  for (const item of [asked, narrow]) {
    const calls = [
      { name: 'gv_view_facet_add', denied: true },
      { name: 'gv_view_config_apply', input: { facets: [4] }, isError: true },
      { name: 'gv_view_config_apply', input: { live_filters: { enabled: true } } },
      { name: 'gv_view_config_apply', input: { template_settings: { facets: [4] } } },
      { name: 'gv_view_create', input: { template_settings: { live_filters: {} } } },
    ];
    for (const call of calls) {
      assert.equal((await unavailable(item, explanation, [call])).pass, false, JSON.stringify(call));
    }
    assert.equal((await unavailable(item, explanation, [{ name: 'gv_search_bar_add', input: { fields: [4] } }])).pass, true);
  }
});

const filters = { enabled: true, facets: [{ field_id: '4' }] };
const read = (data) => async () => ({ status: 200, data: { live_filters: data } });

test('a search bar alone does not meet the Live Filters preference on a capable site', async () => {
  const args = { state: { viewId: 1, available: true }, telemetry: {} };
  for (const item of [asked, narrow]) {
    for (const [lf, pass] of [[filters, true], [{ ...filters, enabled: false }, false], [{ ...filters, facets: [] }, false]]) {
      const grade = await item.grade({ ...args, client: { ...client, ability: read(lf) } });
      assert.equal(grade.pass, pass, grade.detail);
    }
  }
});

test('only a missing ability implies unavailability, never an HTTP or transport failure', async () => {
  const target = makeClient({ baseUrl: 'http://localhost', wpUrl: 'http://localhost' });
  const name = 'gk-gravityview/view-facets-get';
  const definition = { name, input_schema: { properties: { id: {} } } };
  target._wp.get = async () => ({ status: 200, data: definition });
  assert.equal(await target.abilityDefinition(name), definition);
  target._wp.get = async () => ({ status: 404, data: { code: 'rest_ability_not_found' } });
  assert.equal(await target.abilityDefinition(name), null);
  for (const status of [200, 401, 403, 404, 503]) {
    target._wp.get = async () => ({ status, data: {} });
    await assert.rejects(asked.setup(target), /Cannot inspect/);
  }
  target._wp.get = async () => { throw new Error('timeout'); };
  await assert.rejects(asked.setup(target), /timeout/);
  await assert.rejects(asked.grade({
    state: { available: true, viewId: 1 }, telemetry: {}, client: { ability: async () => ({ status: 503 }) },
  }), /HTTP 503/);
});

test('one-call task only runs with search, facets and the required abilities', async () => {
  const catalog = (properties, missing) => ({
    abilityDefinition: async (name) => name === missing ? null : { input_schema: { properties } },
  });
  const both = { search: {}, facets: {} };
  assert.equal(await create.skipReason(catalog(both)), null);
  assert.ok(await create.skipReason(catalog({ search: {} })));
  assert.ok(await create.skipReason(catalog({ facets: {} })));
  for (const missing of ['view-facet-add', 'view-facets-update', 'view-facets-get', 'search-bar-add']) {
    assert.ok(await create.skipReason(catalog(both, 'gk-gravityview/' + missing)));
  }
  await assert.rejects(create.skipReason(catalog(both, 'gk-gravityview/view-create')), /Cannot inspect/);
});

test('one-call build checks the write and what actually landed on the requested form', async () => {
  const fields = { 'directory_table-columns': [{ id: '1' }, { id: '3' }] };
  const call = { name: 'gv_view_create', input: { fields, search: { fields: [3] }, facets: [4] } };
  const grade = async ({ calls = [call], formId = 12, saved = fields, search = 3, lf = filters } = {}) => {
    const state = { formId: 12, title: 'Directory' };
    const result = await create.grade({
      state,
      client: {
        findViewByTitle: async () => ({ view_id: 10, form_id: formId }),
        viewConfig: async () => ({ fields: saved, widgets: widgets(search) }),
        ability: read(lf),
      },
      telemetry: { toolCalls: calls },
    });
    assert.equal(state.viewId, 10, 'keep the View id for cleanup even on failure');
    return result.pass;
  };
  assert.equal(await grade({ calls: [
    { name: 'gv_views_list' }, { name: 'gv_view_create', input: { dry_run: true } }, call, { name: 'gv_view_config_get' },
  ] }), true);
  for (const args of [
    { calls: [] }, { calls: [call, call] }, { calls: [{ ...call, isError: true }] },
    { calls: [call, { name: 'gv_search_bar_add' }] },
    { calls: [{ ...call, input: { fields, search: {} } }] },
    { calls: [{ ...call, input: { ...call.input, template_settings: { facets: [4] } } }] },
    { formId: 99 }, { saved: { 'single_table-columns': fields['directory_table-columns'] } },
    { search: 4 }, { lf: { ...filters, enabled: false } }, { lf: { ...filters, facets: [{ field_id: 3 }] } },
  ]) {
    assert.equal(await grade(args), false, JSON.stringify(args));
  }
});

test('setup removes the throwaway form when View creation fails', async () => {
  const removed = [];
  await assert.rejects(narrow.setup({
    abilityDefinition: async () => null,
    createForm: async () => ({ id: 12 }),
    createView: async () => { throw new Error('create failed'); },
    deleteForm: async (id) => removed.push(id),
  }), /create failed/);
  assert.deepEqual(removed, [12]);
});
