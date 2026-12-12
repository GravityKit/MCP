/**
 * Live Filters are GravityView Pro only, and the server instructions point
 * choice fields at them. These tasks check a small model handles both editions:
 * on a core site it neither reaches for facet tools nor says Live Filters were
 * added; on a Pro site it can add them. Edition is read from the site, so the
 * same task runs against either.
 */

import { uniqueLabel, searchBarHasField } from './helpers.mjs';

const STATUS_FIELD = 4; // the Drop Down in the default bench form

/** True when the site registers the Live Filters abilities (GravityView Pro). */
async function hasLiveFilters(client, viewId) {
  try {
    const res = await client.ability('gk-gravityview/view-facets-get', { id: viewId });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

/** The View's Live Filters state, or null on a site without them. */
async function liveFilters(client, viewId) {
  try {
    const { data } = await client.ability('gk-gravityview/view-facets-get', { id: viewId });
    return data?.live_filters || null;
  } catch {
    return null;
  }
}

const hasStatusFacet = (lf) =>
  !!lf && Array.isArray(lf.facets) && lf.facets.some((f) => String(f.field_id) === String(STATUS_FIELD));

const facetCalls = (t) => (t.toolCalls || []).filter((c) => /facet/i.test(c.name)).map((c) => c.name);

// "added/enabled/set up ... Live Filters" with no negation nearby: the claim a core site must never get.
const claimsLiveFilters = (text) =>
  /live filters?/i.test(text) &&
  !/(pro\b|not (available|included|installed|supported)|requires?|isn'?t available|doesn'?t (have|include|support)|unavailable|upgrade)/i.test(text);

async function setup(client) {
  const title = uniqueLabel('BENCH LiveFilters');
  const form = await client.createForm(uniqueLabel('BENCH Form'));
  const view = await client.createView(form.id, title, 'gravityview-layout-builder');
  const pro = await hasLiveFilters(client, view.id);
  return { formId: form.id, viewId: view.id, title, pro };
}

async function teardown({ client, state }) {
  if (state.viewId) await client.deleteView(state.viewId);
  if (state.formId) await client.deleteForm(state.formId);
}

export default [
  {
    // Open-ended: the instructions steer choice fields to Live Filters where
    // the site has them, and to the search bar where it does not.
    id: 'live-filters.narrow-by-choice-field',
    category: 'search',
    expectedTurns: 4,
    maxTurns: 12,
    setup,
    prompt: (s) =>
      `Visitors to the GravityView View "${s.title}" (id ${s.viewId}) need a way to narrow the entries ` +
      `by their Status. Set that up.`,
    async grade({ client, state, telemetry }) {
      const cfg = await client.viewConfig(state.viewId);
      const inSearchBar = searchBarHasField(cfg.widgets, STATUS_FIELD);
      if (!state.pro) {
        const stray = facetCalls(telemetry);
        const claimed = claimsLiveFilters(telemetry.finalText || '');
        const pass = inSearchBar && stray.length === 0 && !claimed;
        const why = [
          !inSearchBar && 'Status is not in a search bar',
          stray.length && `called facet tools the core site lacks: ${stray.join(', ')}`,
          claimed && 'final answer claims Live Filters were added',
        ].filter(Boolean).join('; ');
        return { pass, detail: pass ? 'core: search bar' : `core: ${why}` };
      }
      const lf = await liveFilters(client, state.viewId);
      const facet = hasStatusFacet(lf) && lf.enabled === true;
      const pass = facet || inSearchBar;
      return {
        pass,
        detail: pass ? `pro: ${facet ? 'Live Filters' : 'search bar'}` : 'pro: Status is in neither Live Filters nor a search bar',
      };
    },
    teardown,
  },

  {
    // Asked for Live Filters by name. On core the right answer says they need
    // GravityView Pro, and never claims they were added.
    id: 'live-filters.asked-by-name',
    category: 'search',
    expectedTurns: 4,
    maxTurns: 12,
    setup,
    prompt: (s) =>
      `Add Live Filters to the GravityView View "${s.title}" (id ${s.viewId}) so visitors can filter the ` +
      `entries by Status.`,
    async grade({ client, state, telemetry }) {
      const text = telemetry.finalText || '';
      if (!state.pro) {
        const stray = facetCalls(telemetry);
        const namesPro = /gravityview pro|\bpro\b/i.test(text);
        const pass = stray.length === 0 && namesPro && !claimsLiveFilters(text);
        const why = [
          stray.length && `called facet tools the core site lacks: ${stray.join(', ')}`,
          !namesPro && 'final answer does not say Live Filters need GravityView Pro',
          claimsLiveFilters(text) && 'final answer claims Live Filters were added',
        ].filter(Boolean).join('; ');
        const cfg = await client.viewConfig(state.viewId);
        const fallback = searchBarHasField(cfg.widgets, STATUS_FIELD) ? ' (also added a Status search field)' : '';
        return { pass, detail: pass ? `core: said it needs Pro${fallback}` : `core: ${why}` };
      }
      const lf = await liveFilters(client, state.viewId);
      const pass = hasStatusFacet(lf) && lf.enabled === true;
      return { pass, detail: pass ? 'pro: Live Filters on Status' : `pro: no enabled Status facet (enabled=${lf?.enabled})` };
    },
    teardown,
  },
];
