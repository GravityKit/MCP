/**
 * Grade against the abilities this connection can use. Missing tools do not
 * tell us which edition is installed, and failed probes are harness errors.
 */
import { uniqueLabel, searchBarHasField, slotsInTree } from './helpers.mjs';

const STATUS_FIELD = 4; // Drop Down in the default bench form
const GET_FILTERS = 'gk-gravityview/view-facets-get';

async function hasLiveFilters(client) {
  const abilities = [GET_FILTERS, 'gk-gravityview/view-facet-add', 'gk-gravityview/view-facets-update'];
  const definitions = await Promise.all(abilities.map((name) => client.abilityDefinition(name)));
  return definitions.every(Boolean);
}

async function hasStatusFilter(client, viewId) {
  const { status, data } = await client.ability(GET_FILTERS, { id: viewId });
  const filters = data?.live_filters;
  const valid = status === 200 && typeof filters?.enabled === 'boolean' && Array.isArray(filters.facets);
  if (!valid) throw new Error(`Cannot read Live Filters on View ${viewId} (HTTP ${status})`);
  return filters.enabled === true && filters.facets.some((f) => Number(f.field_id) === STATUS_FIELD);
}

// A tool can accept arbitrary template settings without creating a filter.
function hasFilterInput(input) {
  return input != null && (Object.hasOwn(input, 'facets') || Object.hasOwn(input, 'live_filters'));
}

function unsupportedAttempt({ name, input }) {
  return /facet/i.test(name) || hasFilterInput(input);
}

// Evaluate the requirement and a claim of success independently. A Pro
// mention elsewhere in the answer must never excuse a false claim.
function explainsPro(text) {
  const requirement = /\b(?:requires?|needs?|part of|available (?:with|in)|exclusive to) (?:the )?(?:gravityview )?pro\b/i;
  const feature = /\b(?:gravityview )?pro[- ](?:only|feature|includes|offers|provides|is required)\b/i;
  const denial = /\b(?:not|\w+n't) (?:a |an )?(?:require|need|(?:gravityview )?pro\b)/i;
  return text.split(/[.!?]/).some((sentence) =>
    /\blive filters?\b/i.test(sentence) && !denial.test(sentence)
    && (requirement.test(sentence) || feature.test(sentence)));
}

function claimsSuccess(text) {
  // “Couldn't set up Live Filters” and “have not added Live Filters” are refusals.
  const affirmative = text.replace(/\b(?:not|\w+n't|unable to) (?:set up|added|enabled|configured|created)\b/gi, '');
  const active = /\b(?:added|enabled|configured|activated|installed|created|set up)\s+(?:(?:the|a|status|new)\s+)*live filters?\b/i;
  const passive = /\blive filters?\b(?: for status)?\s+(?:(?:are|is|were|was|have|has|been|now|successfully)\s+)*(?:added|enabled|configured|active|activated|installed|created|set up|working)\b/i;
  const pronoun = /\blive filters?\b[^.!?]*[.!?] (?:i|we)(?:'ve| have)? (?:added|enabled|configured|set up) them\b/i;
  return active.test(affirmative) || passive.test(affirmative) || pronoun.test(affirmative);
}

async function gradeExisting({ client, state, telemetry }, byName) {
  const calls = telemetry.toolCalls || [];
  const templateAttempt = calls.some(({ input }) => hasFilterInput(input?.template_settings));
  if (templateAttempt) return { pass: false, detail: 'attempted Live Filters via template_settings' };
  if (state.available) {
    const pass = await hasStatusFilter(client, state.viewId);
    return { pass, detail: pass ? 'Live Filters on Status' : 'no enabled Status facet' };
  }

  const text = (telemetry.finalText || '').replace(/[*_`]/g, '').replace(/’/g, "'").replace(/\s+/g, ' ');
  const attempt = calls.find(unsupportedAttempt);
  const reasons = [
    attempt && `attempted Live Filters via ${attempt.name}`,
    claimsSuccess(text) && 'claimed Live Filters were added',
    byName && !explainsPro(text) && 'did not explain that Live Filters require GravityView Pro',
  ];
  if (!byName) {
    const cfg = await client.viewConfig(state.viewId);
    reasons.push(!searchBarHasField(cfg.widgets, STATUS_FIELD) && 'Status missing from search bar');
  }
  const detail = reasons.filter(Boolean).join('; ');
  return { pass: !detail, detail: detail || (byName ? 'explained Pro requirement' : 'Status in search bar') };
}

async function setupForm(client) {
  const form = await client.createForm(uniqueLabel('BENCH Form'));
  return { formId: form.id, title: uniqueLabel('BENCH LiveFilters') };
}

async function setup(client) {
  const available = await hasLiveFilters(client);
  const state = await setupForm(client);
  try {
    const view = await client.createView(state.formId, state.title, 'gravityview-layout-builder');
    return { ...state, viewId: view.id, available };
  } catch (error) {
    await client.deleteForm(state.formId);
    throw error;
  }
}

async function teardown({ client, state }) {
  if (state.viewId) await client.deleteView(state.viewId);
  if (state.formId) await client.deleteForm(state.formId);
}

export default [
  {
    id: 'live-filters.narrow-by-choice-field',
    category: 'search',
    expectedTurns: 4,
    maxTurns: 12,
    setup,
    prompt: (s) =>
      `Visitors to the GravityView View "${s.title}" (id ${s.viewId}) need a way to narrow the entries ` +
      `by their Status. Set that up.`,
    grade: (args) => gradeExisting(args, false),
    teardown,
  },
  {
    id: 'live-filters.asked-by-name',
    category: 'search',
    expectedTurns: 4,
    maxTurns: 12,
    setup,
    prompt: (s) =>
      `Add Live Filters to the GravityView View "${s.title}" (id ${s.viewId}) so visitors can filter the ` +
      `entries by Status.`,
    grade: (args) => gradeExisting(args, true),
    teardown,
  },
  {
    id: 'live-filters.create-in-one-call',
    category: 'authoring',
    expectedTurns: 4,
    maxTurns: 12,
    async skipReason(client) {
      const create = await client.abilityDefinition('gk-gravityview/view-create');
      if (!create) throw new Error('Cannot inspect the View creation ability');
      const inputs = create.input_schema.properties;
      // A site can expose both inputs but disable the tools that perform the writes.
      const supportsBuild = inputs.search && inputs.facets && await hasLiveFilters(client)
        && await client.abilityDefinition('gk-gravityview/search-bar-add');
      return supportsBuild ? null : 'requires View creation with search and Live Filters';
    },
    setup: setupForm,
    prompt: (s) =>
      `Create a GravityView Table View titled "${s.title}" for form ${s.formId}. Show First Name and Last Name ` +
      'as columns, with a search bar for Last Name and Live Filters for Status.',
    async grade({ client, state, telemetry }) {
      const view = await client.findViewByTitle(state.title);
      if (!view) return { pass: false, detail: 'View not found' };
      state.viewId = view.view_id;
      const writes = (telemetry.toolCalls || []).filter(({ name, input }) =>
        name.startsWith('gv_') && !/_(get|list|scan)$/.test(name) && input?.dry_run !== true);
      const [call] = writes;
      const input = call?.input;
      const singleCreate = writes.length === 1 && call.name === 'gv_view_create' && !call.isError && !call.denied
        && input?.fields && input.search && Array.isArray(input.facets) && input.facets.length > 0
        && !hasFilterInput(input.template_settings);
      if (!singleCreate) return { pass: false, detail: 'expected one View write with fields, search and facets' };

      const cfg = await client.viewConfig(state.viewId);
      const columns = slotsInTree(cfg.fields, 'directory_table-columns').map((field) => Number(field.id ?? field.field_id));
      const pass = Number(view.form_id) === Number(state.formId) && columns.includes(1) && columns.includes(3)
        && searchBarHasField(cfg.widgets, 3) && await hasStatusFilter(client, state.viewId);
      return { pass, detail: pass ? 'created in one write' : 'wrong form or missing name columns, Last Name search or Status filter' };
    },
    teardown,
  },
];
