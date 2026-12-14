/**
 * The MCP `instructions` string is delivered to the client every session,
 * regardless of the task at hand. Agent-directed, second-person prose there
 * reads as injected directives "not from the user" and trips the consuming
 * model's prompt-injection defense. Keep the string neutral and declarative,
 * and keep it pointing at the live discovery surface so it stays useful.
 *
 * The string is parsed out of src/index.js the same way scripts/verify-tool-names.mjs
 * does (the single `instructions:` line), so this guards the shipped text.
 */

import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(ROOT, 'src', 'index.js'), 'utf8');

// The instructions value lives on a single source line (verify-tool-names.mjs
// relies on the same shape). Pull the JS string literal out of it.
const instrLine = source.split('\n').find((l) => l.includes('instructions:'));
const match = instrLine && instrLine.match(/instructions:\s*'((?:[^'\\]|\\.)*)'/);
const instructions = match ? match[1].replace(/\\'/g, "'").replace(/\\n/g, '\n') : '';

test('instructions string is present and parseable', () => {
  assert.ok(instructions.length > 0, 'could not extract the instructions string from src/index.js');
});

test('instructions string has no second-person "you" address', () => {
  // Second-person framing is what reads as an injected directive. A neutral,
  // declarative string never needs to address the reader.
  const youAddress = instructions.match(/\byou(?:r|rs|rself)?\b/i);
  assert.equal(
    youAddress,
    null,
    `instructions must not address the agent in the second person, found: ${youAddress && youAddress[0]}`
  );
});

test('instructions string documents the horizontal search-bar mechanism', () => {
  // The one shipped behavior of this fix lives in this prose (the gv_* tool
  // schemas are server-owned). Guard its substance so it can't silently
  // regress: it must name the area_settings row layout AND warn off the
  // search_layout false positive, or a small model reverts to the no-op.
  assert.match(instructions, /area_settings/, 'instructions must document the area_settings layout mechanism');
  assert.match(instructions, /\brow\b/, 'instructions must specify the "row" layout value');
  assert.match(instructions, /search_layout/, 'instructions must name search_layout as the setting to avoid');
});

test('instructions string still names the discovery surface', () => {
  // A *_list discovery tool keeps the dynamic surface findable without the
  // old imperative playbook.
  assert.match(
    instructions,
    /gv_[a-z0-9_]*_list\b/,
    'instructions should name at least one gv_*_list discovery tool'
  );
  assert.match(
    instructions,
    /\bgk_reload_abilities\b/,
    'instructions should name gk_reload_abilities for refreshing the catalog'
  );
});

test('instructions string points at Live Filters and the one-call View build', () => {
  // Agents put choice fields in search bar dropdowns until a tool response named
  // Live Filters, and built Views over 10+ calls before gv_view_create took
  // `search` and `facets` (GVIEW-907). Older GravityView versions lack both, so
  // the text tells the agent to check the inputSchema rather than assume them.
  assert.match(instructions, /Live Filters/, 'instructions must mention Live Filters');
  assert.match(instructions, /`facets`/, 'instructions must name gv_view_create facets');
  assert.match(instructions, /inputSchema/, 'instructions must say to check the inputSchema for support');
});

test('instructions string says Live Filters need GravityView Pro, without naming its tools', () => {
  // GravityView core has no Live Filters tools. Any gv_view_facet_* name in this
  // text made Haiku call that tool on a core site (4 to 6 of 6 bench runs), even
  // when told to check its tool list first.
  assert.match(instructions, /Live Filters are part of GravityView Pro/, 'instructions must say Live Filters need GravityView Pro');
  assert.match(instructions, /no Live Filters tool is listed/, 'instructions must say how to tell a site lacks them');
  assert.doesNotMatch(instructions, /gv_view_facet/, 'instructions must not name a Live Filters tool');
  // Asked for Live Filters on a core site, Haiku hunted through other tools and
  // sent `facets` to gv_view_config_apply before answering.
  assert.match(instructions, /say that Live Filters need GravityView Pro/, 'instructions must give the answer for a request the site cannot meet');
  // gv_view_config_apply stores any template_settings key without checking it, so
  // one core run saved `facets` there and reported Live Filters added. Others
  // searched 3 to 7 tools before answering.
  assert.match(instructions, /template_settings and gv_view_config_apply cannot add them, even when the call succeeds/, 'instructions must rule out template_settings and gv_view_config_apply, whose success is no proof');
  // "a `facets` input" sent 2 of 5 core runs to gv_view_config_apply with a
  // top-level `facets`, which it refused. Only gv_view_create has that input.
  assert.match(instructions, /gv_view_create's `facets` input/, 'instructions must say which tool takes `facets`');
  assert.doesNotMatch(instructions, /or a `facets` input/, 'instructions must not suggest any tool takes `facets`');
  assert.match(instructions, /answer without searching other tools/, 'instructions must tell the agent to answer at once on a site without Pro');
});

test('instructions string does not send agents to a gv_search_bar_add layout input', () => {
  // GravityView 3.15.1 has no `layout` input on gv_search_bar_add. Told to pass
  // layout: "row" "when its inputSchema has `layout`", Haiku passed it anyway on
  // 3.15.1, the call succeeded without arranging anything, and it reported the
  // fields side by side (search.horizontal-layout 0 of 3; 3 of 3 without the
  // sentence). The tool's own description documents `layout` once it exists.
  assert.doesNotMatch(
    instructions,
    /layout: "row" to gv_search_bar_add|gv_search_bar_add[^.]*\blayout\b/,
    'instructions must not point at a gv_search_bar_add layout input'
  );
});

test('instructions string warns that gv_view_widget_patch replaces search_fields_section wholesale', () => {
  // The two-step one-row method copies the whole section back. Without this
  // warning an agent patches only the area_settings bucket and drops every
  // existing search field.
  assert.match(instructions, /gv_view_widget_patch replaces search_fields_section wholesale/, 'instructions must warn that the patch replaces the whole section');
  assert.match(instructions, /every existing field/, 'instructions must say to keep every existing field');
});

test('instructions string keeps the other area_settings keys when setting the row layout', () => {
  // A position bucket's area_settings also holds search_columns (GravityView
  // 3.15.1, SearchWidget::add_search_area_settings). Writing a fresh
  // {"layout": "row"} object over it, as the patch replaces the whole section,
  // drops that setting.
  assert.match(instructions, /keeping its other area_settings keys/, 'instructions must say to keep the bucket\'s other area_settings keys');
  // search_columns N puts N fields per line (search-fields.php adds
  // gv-search-columns-N), so a kept value of 1 leaves them stacked. "0" is Auto.
  assert.match(instructions, /"search_columns": "0"/, 'instructions must set search_columns to "0" for one row');
});
