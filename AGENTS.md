# AGENTS.md — GravityKit MCP

> MCP server for Gravity Forms (primary) and GravityKit products (secondary). It exposes 26 always-on Gravity Forms tools plus a dynamic set of GravityKit product tools generated from the connected site's Foundation Abilities catalog — GravityView is the only GravityKit product implemented so far.

This is the single canonical doc for the project (agents and humans). `CLAUDE.md` simply re-exports it via `@AGENTS.md`.

## Project Identity

- **Package:** `@gravitykit/mcp` v2.8.0
- **Type:** Node.js MCP server (ESM)
- **Purpose:** Full Gravity Forms REST API v2 coverage (26 Gravity Forms tools), plus dynamic GravityKit product tools (GravityView so far) via the WordPress Abilities API
- **Repo:** https://github.com/GravityKit/MCP

## Quick Start

**What this is:** A Node.js MCP (Model Context Protocol) server with two independent capability planes:

- **Plane A — Gravity Forms (`gf_*`), primary.** 26 static tools wrapping the Gravity Forms REST API v2 (forms, entries, feeds, notifications, submissions, field filters, results, and intelligent field management). Always available when Gravity Forms REST credentials work — on any Gravity Forms site.
- **Plane B — GravityKit, secondary.** Tools generated at runtime from the connected site's GravityKit Foundation Abilities catalog; each product registers tools under its own server-owned prefix. They appear only when Foundation is active. GravityView is the only product wired up so far, using the `gv_*` prefix (View authoring, fields, widgets, search, layouts). The plane is product-agnostic: any GravityKit product that registers Foundation abilities shows up automatically under its own prefix.

The two planes are independent: a GF-only site gets the full `gf_*` surface with no abilities; a GravityKit site without GF REST keys still gets its GravityKit tools.

**Main entry point:** `src/index.js`
**Architecture style:** MCP SDK server with stdio transport, one HTTP client per plane, composable validation
**Key dependency:** `@modelcontextprotocol/sdk` ^1.0.0

## Repository Map

```
MCP/
├── package.json              # @gravitykit/mcp, ESM, npm scripts
├── mcp.json                  # MCP manifest (tool catalog, auth config)
├── .env.example              # All env vars documented
├── AGENTS.md                 # Canonical agent + developer docs (this file)
├── CLAUDE.md                 # Claude Code entry point — re-exports AGENTS.md (@AGENTS.md)
├── src/
│   ├── index.js              # Server bootstrap, two-plane init, tool registration, handler routing
│   ├── gravity-forms-client.js  # GravityFormsClient: GF REST HTTP client, all gf_* API methods
│   ├── wp-client.js          # WordPressClient: product-agnostic authenticated WP transport (Plane B)
│   ├── version.js            # VERSION + USER_AGENT, single-sourced from package.json
│   ├── server-runtime.js     # Pure helpers: runPlaneInit, buildToolList, classifyAbilityCall
│   ├── approval.js           # Asks the person (MCP elicitation) about changes an ability refuses with *_approval_required
│   ├── abilities/
│   │   ├── loader.js         # loadAbilitiesAsTools() — turns the live Abilities catalog into product tools (GravityView → gv_*)
│   │   └── schema-shape.js   # Publishes only the limits WordPress enforces, in 2020-12 (Foundation's rule); [] to {} where the output schema says object
│   ├── gravityview/          # GravityView test/demo harness (NOT runtime — gv_* come from abilities/)
│   │   ├── inspector-client.js  # Client for /wp-json/gravityview/v1 (only when DOING_GRAVITYVIEW_TESTS)
│   │   └── view-validator.js    # Client-side structural + schema-aware validation for the inspector
│   ├── field-operations/     # Intelligent field management layer (gf_* field tools)
│   │   ├── index.js          # Factory, tool definitions, handler functions
│   │   ├── field-manager.js  # FieldManager: CRUD orchestrator
│   │   ├── field-dependencies.js  # DependencyTracker: conditional logic/merge tag scanning
│   │   └── field-positioner.js    # PositionEngine: page-aware field positioning
│   ├── field-definitions/
│   │   ├── field-registry.js # 46 field types with metadata, validation, storage patterns
│   │   └── loader.js         # Registry loader
│   ├── config/
│   │   ├── auth.js           # BasicAuthHandler, OAuth1Handler, AuthManager
│   │   ├── validation.js     # ValidationFactory, BaseValidator, domain validators
│   │   ├── validation-chain.js  # Composable rule chain system
│   │   ├── validation-rules.js  # Individual validation rules
│   │   ├── validation-config.js # Validation constants and enums
│   │   ├── validators.js     # Domain-specific validators (forms, entries, feeds, etc.)
│   │   ├── field-validation.js  # FieldAwareValidator for field-specific rules
│   │   └── test-config.js    # Dual test/live environment config, TestFormManager
│   └── utils/
│       ├── compact.js        # stripEmpty() — recursive null/empty/false stripping for token optimization
│       ├── merge-guard.js    # guardMerge()/droppedPaths() — refuses gf_update_form/gf_update_feed calls that would drop stored keys
│       ├── logger.js         # MCP-safe logger (stderr in MCP mode, console in test)
│       └── sanitize.js       # Credential masking for safe logging
├── test/                     # Test suites — top-level, NOT published (see Packaging)
│   ├── run.js                # Custom test runner (npm run test:unit)
│   ├── helpers.js            # Mock data generators, test utilities
│   ├── integration.test.js   # Live API integration tests (npm test)
│   ├── views.test.js, views-stress.test.js   # GravityView inspector + abilities coverage
│   ├── abilities-loader.test.js              # Abilities catalog → gv_* tool generation
│   └── *.test.js             # forms, entries, feeds, fields, validation, submissions, compact, sanitize, …
├── scripts/
│   ├── check-env.js          # Environment validation script
│   ├── check-docs.mjs        # Doc-freshness guard for AGENTS.md (offline; npm run lint:docs)
│   ├── verify-tool-names.mjs # Cross-check doc/instruction tool names vs registered tools (needs live site)
│   ├── lib/
│   │   └── ability-catalog.mjs  # collectAbilityNames() — paginated Abilities catalog reader
│   ├── stress-abilities.mjs  # Synthetic abilities-loader stress/contract test
│   ├── setup-test-data.js    # Test data seeding
│   ├── test-field-ops.js     # Field operations smoke test
│   ├── test-server-output.js # Server output verification
│   └── verify-field-tools.js # Field tool registration check
└── .github/workflows/
    ├── publish.yml           # npm publish workflow
    ├── security.yml          # Security scanning
    └── test.yml              # CI test runner
```

## Architecture

### Two capability planes

The server registers tools from two independent sources, initialized separately so a failure in one never blocks the other:

- **Plane A — Gravity Forms (`gf_*`).** Static tool definitions in `src/index.js` (`GF_TOOL_DEFINITIONS`) plus the field tools from `src/field-operations/index.js` (`fieldOperationTools`). Backed by `GravityFormsClient` against the GF REST API v2. 26 tools, always present once GF credentials validate.
- **Plane B — GravityKit.** Generated at runtime by `src/abilities/loader.js` from the connected site's Abilities catalog, backed by `WordPressClient`; each product's tools carry its own prefix (GravityView → `gv_*`). The catalog is fetched in the background after startup; tools appear once it loads (the server advertises `tools.listChanged`). A single built-in tool, `gk_reload_abilities`, forces a re-fetch.

### Initialization Flow

1. `src/index.js` loads env vars via dotenv (CWD first, then project dir).
2. Creates the MCP `Server` with `tools.listChanged` capability and the two-plane server instructions.
3. **Plane A:** `initializeClient()` constructs `GravityFormsClient` from `process.env`; its `AuthManager` selects Basic or OAuth; `validateRestApiAccess()` probes Forms/Entries/Feeds; field operations (`FieldManager`, `DependencyTracker`, `PositionEngine`) are wired up.
4. **Plane B:** constructs `WordPressClient` and kicks off a fire-and-forget abilities catalog fetch (`loadAbilitiesAsTools`). Startup never blocks on it; failures self-heal on the next `gv_*` call (after a cooldown) or via `gk_reload_abilities`.
5. Server connects to `StdioServerTransport`.

### Core Concepts

**GravityFormsClient** (`gravity-forms-client.js`): Single class wrapping all GF API endpoints. Each method uses the `validateAndCall(toolName, input, apiCall)` pattern — validates input via `ValidationFactory`, then executes the HTTP call. Update operations (forms, entries, feeds) fetch-then-merge at the top level only: a top-level key you omit is kept, but a nested object you send (a feed's `meta`, a form's `fields`/`confirmations`/`notifications`/`button`) replaces the stored one whole, because Gravity Forms writes it whole. `gf_update_form` and `gf_update_feed` share one guard (`utils/merge-guard.js`) that refuses a nested object which would drop stored keys, unless the caller lists the property in `replace`. Returns minimal payloads.

**WordPressClient** (`wp-client.js`): Product-agnostic authenticated WordPress transport for Plane B. The abilities loader rides it to reach the Foundation catalog (`/wp-json/gravitykit/v1/...`) and the WP core Abilities API (`/wp-json/wp-abilities/v1/...`). Auth is a WordPress Application Password via HTTP Basic; when `GRAVITYKIT_WP_*` creds aren't set it falls back to `GRAVITY_FORMS_CONSUMER_KEY`/`SECRET` (commonly the same WP user + app password), which keeps both planes on one site. It records `gravityFormsBaseUrl` and `hostMismatch` so a split target is reportable.

**Abilities loader** (`abilities/loader.js`): `loadAbilitiesAsTools(wpClient)` builds the GravityKit product tool definitions + handlers from the live catalog (GravityView's carry the `gv_*` prefix). Source-preference chain: (1) Foundation catalog `/wp-json/gravitykit/v1/abilities` (server-filtered to GravityKit, server-owned tool names), (2) WP core catalog `/wp-json/wp-abilities/v1/abilities` (filtered client-side on Foundation's stamped `meta.gk_registered_by`), (3) an empty tool set naming the catalog that answered, when a catalog answers with no GravityKit abilities, (4) throw only if neither catalog can be reached (caller leaves `gv_*` unregistered and retries — self-healing). **Tool names are owned by the server** via each ability's `mcp_tool_name` (from the product's `mcp_prefix`, or the full product slug); abilities without one are skipped with a warning rather than client-invented. Handlers execute abilities at `/wp-abilities/v1/abilities/{name}/run` with the HTTP method derived from annotations (`readonly` → GET, `destructive`+`idempotent` → DELETE, else POST).

**Approval prompts** (`approval.js`): An ability that takes `person_approved` refuses some changes with an `*_approval_required` error; `data.errors[]` (or `data`) carries `setting` and `question`. When the client supports form elicitation, the server hides `person_approved` from `tools/list`, drops it when sent anyway, asks the person, and repeats the call with their approval. No, no answer and a failed prompt all save nothing. A refusal that also holds other mistakes goes back to the agent without the approval errors, and nobody is asked until those are fixed. Without elicitation the input stays visible and the site's refusal tells the agent to ask in the chat. Product-agnostic: any ability following this shape gets the prompt.

**GravityView harness** (`gravityview/inspector-client.js`, `view-validator.js`): The Inspector client and validator target `/wp-json/gravityview/v1` routes that exist only when `DOING_GRAVITYVIEW_TESTS` is defined server-side. They are the integration-test and demo harness — **not** a runtime dependency. Runtime `gv_*` tools come from the abilities loader.

**AuthManager** (`config/auth.js`): Credential-aware selection between `BasicAuthHandler` and `OAuth1Handler` — app-password creds get Basic (HTTPS or local URLs); `ck_`/`cs_` key pairs get Basic on HTTPS, OAuth on plain HTTP (matching the GF server's `is_ssl()` gate for key Basic auth). Explicit `GRAVITY_FORMS_AUTH_METHOD` overrides.

**ValidationFactory** (`config/validation.js`): Central validation dispatcher. `validateToolInput(toolName, input)` routes to domain-specific validators. Composable rule chains (`validation-chain.js`) for reusable validation logic.

**FieldManager** (`field-operations/field-manager.js`): Handles field CRUD within REST API v2 constraints (fields are properties of form objects, not separate endpoints). Generates integer IDs via max+1, creates compound sub-inputs for address/name/creditcard fields.

**Field Registry** (`field-definitions/field-registry.js`): Metadata for all 46 Gravity Forms field types — categories, storage patterns (simple/compound/special), validation rules, variants, and capability flags.

### Data Flow

```
MCP Client → stdio → Server.CallToolRequestSchema handler
  → switch(name):
      gf_* / field tools → wrapHandler(GravityFormsClient.method)
                           → validateAndCall → ValidationFactory → axios (auth interceptor)
                           → minimal result
      gv_*               → ability handler → WordPressClient → /wp-abilities/v1/.../run
      gk_reload_abilities → force catalog re-fetch
  → JSON.stringify(result) → compact MCP content block (no pretty-print)
  ← { content: [{ type: "text", text: "..." }] }
```

### Token Optimization

Responses are optimized for minimal token usage:

- **Compact JSON**: `JSON.stringify(result)` — no pretty-printing (no `null, 2`).
- **Minimal payloads**: No redundant `message`, `created`/`updated` booleans, or echo-back of input IDs. GET methods return `{ resource: data }`; mutations return only what can't be inferred (e.g., delete returns `{ deleted: true, id, permanently }`).
- **Summary/detail modes**: `gf_list_field_types` defaults to summary mode (`type`, `label`, `category`). Pass `detail=true` for full metadata; add `include_variants=true` for variant data.
- **Compact mode (default on)**: `stripEmpty()` (`utils/compact.js`) recursively removes `null` and `""` from all responses. `false` is preserved (semantic meaning). Entry tools also strip plugin-added meta keys (e.g., `gv_revision_*`, `helpscout_conversation_id`) via `stripEntryMeta()`, keeping only core properties and numbered field values. Pass `compact=false` for full raw data.
- **Terse descriptions**: All tool and property descriptions are kept terse to reduce `tools/list` overhead.

### Tool Categories

**Plane A — Gravity Forms (`gf_*`), 26 static tools:**

| Category | Tools | Client Methods |
|----------|-------|----------------|
| Forms | `gf_list_forms`, `gf_get_form`, `gf_create_form`, `gf_update_form`, `gf_delete_form`, `gf_validate_form` | `listForms`, `getForm`, `createForm`, `updateForm`, `deleteForm`, `validateForm` |
| Entries | `gf_list_entries`, `gf_get_entry`, `gf_create_entry`, `gf_update_entry`, `gf_delete_entry` | `listEntries`, `getEntry`, `createEntry`, `updateEntry`, `deleteEntry` |
| Submissions | `gf_submit_form_data`, `gf_validate_submission` | `submitFormData`, `validateSubmission` |
| Notifications | `gf_send_notifications` | `sendNotifications` |
| Feeds | `gf_list_feeds`, `gf_get_feed`, `gf_create_feed`, `gf_update_feed`, `gf_patch_feed`, `gf_delete_feed` | `listFeeds`, `getFeed`, `createFeed`, `updateFeed`, `patchFeed`, `deleteFeed` |
| Utilities | `gf_get_field_filters`, `gf_get_results` | `getFieldFilters`, `getResults` |
| Field Ops | `gf_add_field`, `gf_update_field`, `gf_delete_field`, `gf_list_field_types` | via `fieldOperationHandlers` → `FieldManager` |

**Plane B — GravityKit, dynamic.** Generated from the catalog, so the exact set depends on the connected site's GravityKit products and versions — each product under its own prefix; discover at runtime, don't hard-code. GravityView (prefix `gv_*`) currently contributes tool families for View lifecycle (`gv_view_create`, `gv_view_config_apply`, `gv_view_delete`, …), fields (`gv_view_field_add`/`patch`/`move`/`remove`), grid rows, widgets, search fields, and discovery/schema (`gv_layouts_list`, `gv_widgets_list`, `gv_field_type_schema_get`, `gv_available_fields_get`, …). Plus the built-in `gk_reload_abilities`. Use the `gv_*_list` discovery tools and `gv_field_type_schema_get` to introspect what's available; the server `instructions` string documents the GravityView authoring flow. To re-verify that prose tool names still match the live catalog, run `npm run verify:tool-names` (see Releasing).

### Response Shapes

GET/list methods return just the data:
```javascript
{ form: responseData }              // gf_get_form
{ forms: responseData, total_count, total_pages }  // gf_list_forms
{ entries: responseData, total_count }              // gf_list_entries
{ entry: responseData }             // gf_get_entry; gf_create_entry returns the entry read back after the POST
{ feed: responseData }              // gf_get_feed, gf_create_feed, gf_update_feed, gf_patch_feed
{ feeds: responseData }             // gf_list_feeds (pass form_id to scope to one form)
```

Mutation methods return minimal confirmation:
```javascript
{ deleted: true, form_id, permanently }  // gf_delete_form, gf_delete_entry
{ deleted: true, feed_id }               // gf_delete_feed
{ valid: true/false, validation_messages }  // gf_validate_form, gf_validate_submission
{ success: true/false, entry_id, confirmation_message, validation_messages }  // gf_submit_form_data
{ sent, notifications_sent, reason? }  // gf_send_notifications (sent is false, with a reason, when GF sent none)
```

## Conventions

### File & Class Naming

- Files: `kebab-case.js` (e.g., `field-manager.js`, `gravity-forms-client.js`)
- Classes: `PascalCase` (e.g., `GravityFormsClient`, `FieldManager`, `WordPressClient`)
- Exports: Named exports for classes, default export for the primary class per file
- Test files: `{module-name}.test.js` in the top-level `test/` directory

### Module System

- ESM throughout (`"type": "module"` in package.json)
- Imports in `src/` and `test/` use the `.js` extension (required for ESM). `bench/` is the exception: its files are `.mjs` on disk, so its imports use `.mjs`; changing them to `.js` fails with `ERR_MODULE_NOT_FOUND`.
- `__dirname` shimmed via `fileURLToPath(import.meta.url)` where needed

### Error Handling Pattern

All tool handlers use `wrapHandler()` in `src/index.js`:
- Checks client initialization
- Wraps the result in MCP content blocks `{ content: [{ type: "text", text: JSON.stringify(result) }] }`
- Catches errors → `createErrorResponse()` with sanitized details
- Error details pass through `sanitize()` to mask credentials

### API Method Pattern

Every `GravityFormsClient` method follows this pattern:
```javascript
async methodName(params) {
  return this.validateAndCall('tool_name', params, async (validated) => {
    const response = await this.httpClient.get/post/put/delete(path, data);
    return { resource: response.data };  // Minimal return — no redundant fields
  });
}
```

Update methods (forms, entries, feeds) always **fetch-then-merge** to preserve existing data:
```javascript
const existing = await this.httpClient.get(`/resource/${id}`);
const merged = { ...existing.data, ...updates };
await this.httpClient.put(`/resource/${id}`, merged);
```

The spread is **shallow**. A nested object in `updates` replaces the stored one, and Gravity Forms has no merge of its own to fall back on (`GFAPI::update_form` re-keys confirmations and notifications by id and writes each column whole; `fields` and `button` are written whole too). So `updateForm` and `updateFeed` both run `guardMerge` (`utils/merge-guard.js`) before the PUT: for every top-level key the call sends, a stored key the sent value omits is recorded (recursing into objects, and into arrays whose members all have ids, matched by id), and the call is refused, naming every path, unless `replace` lists that property. `replace: ["meta"]` or `replace: ["confirmations"]` proceeds and returns `removed_keys`. Refusing, rather than deep-merging, is deliberate: a deep merge would silently keep what a caller who sent the full desired map meant to remove. A stored `null` or `''` is not counted, because the compact reader never shows it; a caller who reads, edits and sends back is missing those keys without having removed anything. A key set to `null` is an explicit clear. Arrays without ids (choices, rules) and scalars replace as sent. `gf_patch_feed` is the partial update for feeds (GF merges `meta` keys) and refuses `replace`; there is no patch for forms, so point callers at `gf_update_field` and `gf_delete_field`.

Confirmations and notifications are given ids before the guard runs (`assignSettingIds`), because GF files each member under its `id` and a member without one lands under `""`, where a second one overwrites it. A member with no id gets the key it was sent under, or a generated 13-character hex id when the key is empty or taken; generated ids come back as `assigned_ids`. The ids come first so the guard compares members the way GF will key them. The notification `event` default applies only to notifications the call adds, so it cannot hide a stored notification losing its `event`: the guard refuses that resend.

Entry writes are checked before they are sent: a key that names no field (or sub-input) on the form is refused, as is a value nested under a non-field key such as `entry`. Sub-inputs take the dotted spelling (`6.3`); `6_3` is rewritten to it and two different values for one sub-input are refused, the same rule `gf_submit_form_data` applies to `input_5.3` / `input_5_3`. GF answers `POST /entries` with the request body, so `createEntry` reads the entry back by id (`GET /entries/{id}`) and returns that.

### Delete Safety

All GF delete operations (`deleteForm`, `deleteEntry`, `deleteFeed`) check `this.allowDelete` first, controlled by `GRAVITY_FORMS_ALLOW_DELETE=true`. Without it, deletes throw immediately. The same gate applies to ability-derived tools whose catalog annotations mark them `destructive` (e.g. `gv_view_delete`): the abilities loader refuses to execute them unless `GRAVITY_FORMS_ALLOW_DELETE=true`, and their MCP tool definitions carry `destructiveHint` so clients can confirm before running.

### Logging

`utils/logger.js` routes all logs to stderr in MCP mode (keeps stdout clean for JSON-RPC). In test mode it uses console.log. Sensitive data is masked via `utils/sanitize.js`. Never use `console.log` in server code.

## Extension Patterns

### Adding a New Gravity Forms Tool

1. **Define the tool schema** in `src/index.js` (in `GF_TOOL_DEFINITIONS`, surfaced by the `ListToolsRequestSchema` handler) with a concise description:
   ```javascript
   {
     name: 'gf_new_tool',
     description: 'Short description',  // Keep terse for token efficiency
     inputSchema: { type: 'object', properties: {...}, required: [...] }
   }
   ```
2. **Add the client method** in `gravity-forms-client.js` using `validateAndCall`, returning minimal data.
3. **Add validation** in `config/validation.js` inside `ValidationFactory.validateToolInput()`.
4. **Add the handler route** in the `CallToolRequestSchema` switch in `src/index.js`.
5. **Write the failing test first** (TDD — see Test-Driven Development above), then implement steps 1–4 to make it pass. Tests live in `test/`, importing the source under test as `../src/…` (see `forms.test.js`).

### Adding GravityKit Product Tools

GravityKit product tools (e.g. GravityView's `gv_*`) are **not** defined in this repo — they come from the connected site's Foundation Abilities catalog. To add or change them, register/modify abilities in the relevant GravityKit product (the server stamps each ability's `mcp_tool_name`); the loader picks them up automatically. After a catalog change, run `gk_reload_abilities` (live) or `npm run verify:tool-names` to confirm names.

### Adding a New Field Type to the Registry

Add an entry in `field-definitions/field-registry.js`:
```javascript
newfield: {
  type: 'newfield',
  label: 'My New Field',
  category: 'standard',  // standard | advanced | pricing | post
  supportsRequired: true,
  supportsConditionalLogic: true,
  storage: { type: 'string', format: 'single' },  // or 'compound'
  validation: { maxLength: 255 },
  variants: { default: { label: 'Default', settings: {} } }
}
```
For compound fields (multi-input like address/name), set `storage.type: 'compound'` and add sub-input generation logic in `field-manager.js` (`generateSubInputs()`).

### Adding a New Validation Rule

1. Create the rule class in `config/validation-rules.js`
2. Add the chainable method in `config/validation-chain.js`
3. Use it in validators via `validate('fieldName').newRule()`

## Test-Driven Development (required)

All development here is **test-first** — features, bug fixes, refactors, behavior changes. The cycle is non-negotiable:

1. **RED** — write one failing test that pins the intended behavior, and run it to watch it fail *for the right reason*. No production code before this.
2. **GREEN** — write the minimal code to make it pass; keep the rest of the suite green.
3. **REFACTOR** — clean up with the tests staying green.

A test that passes the first time you run it proves nothing — if you can't point to the RED run, it isn't TDD. Extract logic into a testable unit instead of burying it inline where it can't be exercised (e.g. `feedUnavailable` and `collectAbilityNames` were extracted so their behavior is covered, RED-then-GREEN). Bug fixes start with a failing test that reproduces the bug.

Pure-function/unit tests use `node:test` and live in `test/` (run via `npm run test:node`); see Testing. Never wire a fix into the codebase ahead of its failing test.

## Development

### Setup

```bash
npm install
cp .env.example .env   # Edit with your Gravity Forms API credentials
npm run check-env      # Verify environment
npm run dev            # Dev with auto-reload
npm run inspect        # Debug with MCP Inspector
```

### Required Environment (Plane A — Gravity Forms)

```
GRAVITY_FORMS_BASE_URL=https://...   # WordPress site URL (no trailing slash)
# Recommended — WordPress application password (Users > Profile):
GRAVITY_FORMS_CONSUMER_KEY=wp_username
GRAVITY_FORMS_CONSUMER_SECRET="xxxx xxxx xxxx xxxx xxxx xxxx"
# Or a Gravity Forms API key (Forms > Settings > REST API), e.g. read-only:
# GRAVITY_FORMS_CONSUMER_KEY=ck_...
# GRAVITY_FORMS_CONSUMER_SECRET=cs_...
# Either way: check "Enable access to the API" on Forms > Settings > REST API once.
```

Shorthand aliases `GF_CONSUMER_KEY`, `GF_CONSUMER_SECRET`, `GF_URL` are also supported (resolved in `test-config.js`).

### GravityKit Environment (Plane B — abilities)

```
# Optional — only needed for gv_* tools. Falls back to GRAVITY_FORMS_* when unset.
GRAVITYKIT_WP_URL=https://...        # WordPress site URL (usually same as GF)
GRAVITYKIT_WP_USERNAME=wp_username
GRAVITYKIT_WP_APP_PASSWORD="xxxx xxxx xxxx xxxx xxxx xxxx"
```

`WordPressClient` resolves the base URL from `GRAVITYKIT_WP_URL` → `GRAVITY_FORMS_BASE_URL` → `WORDPRESS_LOCAL_DEV_TEST_URL`, and credentials from `GRAVITYKIT_WP_*` → `GRAVITY_FORMS_CONSUMER_KEY`/`SECRET` → `WP_USERNAME`/`WP_APP_PASSWORD` → `WORDPRESS_LOCAL_DEV_TEST_ADMIN_*` (`src/wp-client.js` `resolveBaseUrl()` + constructor). On most single-site setups the GF credentials already double as the WP app password, so no extra config is needed. It reads its environment through `testConfig.resolveEnv()`, the same remap `GravityFormsClient` runs, so in test mode both planes follow `GRAVITY_FORMS_TEST_BASE_URL`.

- **Only `GRAVITYKIT_WP_URL` can send the two planes to different hosts.** `WORDPRESS_LOCAL_DEV_TEST_*` is last in each resolution chain, below the Gravity Forms target, because `~/.monokit/.env` sets it to `https://dev.test` and every MonoKit shell inherits it — ranked above `GRAVITY_FORMS_BASE_URL` it captured every session that pinned only the GF vars, sending the abilities plane to `dev.test` while `gf_*` worked against the intended site. Both planes now land on the Gravity Forms site unless a caller says otherwise. When they do end up on different hosts, `WordPressClient.hostMismatch` carries both, a startup stderr warning names them, and `gk_reload_abilities` reports `host_mismatch` beside `site_url` — a split is allowed (a separate WP root is a documented configuration) but never silent. A WordPress root under the *same* host, e.g. a subdirectory install, is one site and is not a split. [gotcha]
- **`gk_reload_abilities` has three states, not two.** A catalog that answers HTTP 200 with `[]` is a reachable, empty catalog: `loaded: true`, `ability_tool_count: 0`, `catalog_source` naming the catalog that answered, and a note telling you to activate a product then reload. Only a catalog nobody could reach reports no source. The loader throws only when NEITHER catalog can be read (`src/abilities/loader.js`); `fetchCoreEntries()` returning `[]` is an answer, not a failure. The note strings live in `abilitiesStatusNote()` (`src/server-runtime.js`).

### Optional Environment

```
# GRAVITY_FORMS_AUTH_METHOD=basic     # Override auto-selection only (see Gotcha #3)
# GRAVITY_FORMS_ALLOW_HTTP_BASIC_AUTH=false  # Basic to a REMOTE plain-HTTP host
GRAVITY_FORMS_ALLOW_DELETE=false      # Must be 'true' to enable delete operations
GRAVITY_FORMS_TIMEOUT=30000           # Request timeout in ms
GRAVITY_FORMS_MAX_RETRIES=3           # Catalog fetch retries on 429/502/503/504 and network errors
GRAVITY_FORMS_DEBUG=false             # Enable debug logging (stderr)
GRAVITY_FORMS_ALLOW_SELF_SIGNED_CERTS=false     # Allow self-signed certs (local dev only)
```

**Note:** `GRAVITY_FORMS_RETRY_DELAY`, `GRAVITY_FORMS_RATE_LIMIT`, and `GRAVITY_FORMS_RATE_WINDOW` appear in older docs but are NOT implemented in source code.

### Test Environment

```
GRAVITY_FORMS_TEST_BASE_URL=          # Test site URL
GRAVITY_FORMS_TEST_CONSUMER_KEY=      # Test site API key
GRAVITY_FORMS_TEST_CONSUMER_SECRET=   # Test site API secret
GRAVITY_FORMS_TEST_AUTH_METHOD=       # Override auth method for test site
GRAVITY_FORMS_TEST_TIMEOUT=           # Override timeout for test site
GRAVITYKIT_MCP_TEST_MODE=true         # Enable test mode (remaps TEST_* vars)
```

Shorthand aliases: `TEST_GF_URL`, `TEST_GF_CONSUMER_KEY`, `TEST_GF_CONSUMER_SECRET`, `TEST_WP_USER`, `TEST_WP_PASSWORD`. Legacy: `GRAVITYMCP_TEST_MODE` and `GRAVITY_FORMS_TEST_URL` are also supported. Test mode also activates when `NODE_ENV=test`.

### Testing

```bash
npm run test:unit      # Unit tests via custom runner
npm run test:node      # node:test unit suites (field ops, helpers, ability-catalog, bench grader/runner)
npm run test:auth      # Authentication tests
npm run test:forms     # Forms endpoint tests
npm run test:entries   # Entries endpoint tests
npm run test:feeds     # Feeds endpoint tests
npm run test:tools     # Tool registration validation
npm run test:views     # GravityView inspector/validator tests
npm run test:all       # Run everything sequentially
npm test               # Integration tests (requires live API)
```

Two unit harnesses run side by side: the **custom `TestRunner`** (suites export a runner and are registered in `test/run.js`, run via `npm run test:unit`) and **`node:test`** (suites are listed in the `test:node` script in `package.json`, run via `npm run test:node`) — the latter includes the dev-only bench grader/runner tests (`test/bench-*.test.js`). A new suite only runs once it is registered in the matching place. `test/helpers.js` provides mock data generators (`generateMockForm`, `generateMockEntry`, `generateMockFeed`). For integration tests, set `GRAVITY_FORMS_TEST_*` env vars pointing to a test WordPress site; test forms are prefixed with `TEST_` and auto-cleaned via `TestFormManager`. **See `test/AGENTS.md` for which harness to use, how to register a new test, and how the `bench/` AI gate relates to the unit suites.**

### Building

No build step — pure ESM JavaScript, runs directly with `node src/index.js`. Requires Node.js >= 18.

## Gotchas

1. **Fields are form properties, not separate endpoints.** The Gravity Forms REST API has no direct field CRUD endpoints. All field operations fetch the entire form, modify the fields array, then PUT the whole form back. This is why `FieldManager` exists as a layer on top of `GravityFormsClient`.

2. **Stdout is reserved for JSON-RPC.** In MCP mode, ALL logging must go to stderr. `console.log` corrupts the transport. Use `logger.info/error/warn`.

3. **Auth method is credential-aware.** `AuthManager` picks the transport from the credential shape: app-password creds use Basic over HTTPS or local URLs; `ck_`/`cs_` key pairs use Basic over HTTPS and OAuth 1.0a over plain HTTP (Gravity Forms only checks key-pair Basic auth when `is_ssl()`). An explicit `GRAVITY_FORMS_AUTH_METHOD` is always honored — including `basic` over remote HTTP, so don't set it in `.env` "just in case". Remote-HTTP Basic without an explicit method needs `GRAVITY_FORMS_ALLOW_HTTP_BASIC_AUTH=true`.

4. **Update operations fetch-then-merge, shallowly.** `updateForm`, `updateEntry`, and `updateFeed` GET the existing resource, merge, then PUT — two HTTP calls per update (three when an entry update names fields, because the form is fetched to check the keys). If the resource changes between GET and PUT, the intermediate change is overwritten. The merge replaces any nested object you send, so `updateForm` and `updateFeed` refuse a nested object that would drop stored keys unless `replace` names the property (see API Method Pattern). The check runs inside the mutex, after the GET, so it sees the same stored state the PUT overwrites. **Field operations are the same pattern and had no lock across it until 2.6.0.** `FieldManager.addField`/`updateField`/`deleteField` GET the form, change `fields`, and PUT the whole form back. `replaceForm` locked only the PUT, so parallel calls read one stored state, `assignFieldIds` gave all ten the same max+1 id, and the last PUT won while every caller was told it succeeded (measured live: ten parallel `gf_add_field`, ten successes, one field). They now run inside `FieldManager.inFormTransaction`, which holds `form:<id>` across GET, change and PUT; `resourceMutex.withLock` is reentrant per async call chain (AsyncLocalStorage), which is why `replaceForm` taking the same key inside that lock does not deadlock (`acquire()` alone is not reentrant). Any new code that does GET-then-`replaceForm` must wrap both in that lock. **What stays true:** the mutex is per process. A second MCP instance, wp-admin, or a cron job can still change the form between the read and the write, and that edit is lost. Gravity Forms has no ETag, `If-Match`, or version check on `PUT /forms/{id}` (`GFAPI::update_form` writes whatever it is given), so there is no compare-and-swap to build on; GravityView's `version` string has no GF equivalent. Serialized means slow: parallel field operations on one form take turns, one GET plus one PUT each.

5. **Field ID generation uses max+1.** If field ID 10 is deleted, the next field gets ID 11, not 10. IDs are never reused within a form.

6. **Compound field sub-input IDs use dot notation.** Address field 5 has sub-inputs `5.1` (street), `5.2` (line 2), etc. These IDs are strings, not numbers. Entry data uses these dot-notation keys.

7. **Delete operations are disabled by default.** `GRAVITY_FORMS_ALLOW_DELETE=true` must be set explicitly, or `deleteForm`/`deleteEntry`/`deleteFeed` throw. Intentional safety.

8. **`mcp.json` may be stale.** The runtime source of truth is `GF_TOOL_DEFINITIONS` + the `ListToolsRequestSchema` handler in `src/index.js`, `fieldOperationTools` in `field-operations/index.js` (26 `gf_*` tools), the built-in `gk_reload_abilities`, and the dynamic `gv_*` tools from the abilities loader.

9. **Self-signed certs for local dev.** Set `GRAVITY_FORMS_ALLOW_SELF_SIGNED_CERTS=true` to bypass certificate validation for local WordPress (Laravel Valet, Local WP, etc.). Never in production.

10. **Validation has legacy and new patterns.** A `BaseValidator` legacy layer wraps the newer `ValidationChain` and domain validators. Both paths are active. New code should use the chain system in `validation-chain.js`.

11. **`gf_list_field_types` defaults to summary mode.** Returns only `type`, `label`, `category`. Pass `detail=true` for full metadata; add `include_variants=true` for variants. Prevents dumping thousands of tokens for all 46 field types.

12. **Test mode resolves env vars at client construction.** When `GRAVITYKIT_MCP_TEST_MODE=true` (or legacy `GRAVITYMCP_TEST_MODE=true`), `testConfig.resolveEnv()` remaps `GRAVITY_FORMS_TEST_*` → `GRAVITY_FORMS_*`. The rest of the client and AuthManager work unchanged.

13. **`gv_*` tools load asynchronously and self-heal.** The abilities catalog is fetched in the background after startup, so `gv_*` tools may be absent for a moment (the server emits a `tools/listChanged` once they arrive). If a catalog fetch fails, it retries after a cooldown or immediately on `gk_reload_abilities`. The `src/gravityview/` Inspector client is a test/demo harness only — runtime `gv_*` come from the abilities loader.

14. **The entries API does not mask card numbers or drop passwords; only a submission does.** GF's masking lives in `GF_Field::get_value_save_input()` (`GF_Field_CreditCard`: last four digits of `.1`, the rest `X`; `GF_Field_Password`: returns `''`). Its callers are `GFFormsModel::save_input()` and `get_prepared_input_value()`, reached from `save_lead()` (a submission or the entry editor). `GFAPI::add_entry` and `update_entry` instead pass `$entry[$input_id]` straight to `GFFormsModel::queue_batch_field_operation()`, and for a creditcard they loop every entry in `$field->inputs`, not the `.1`/`.4` a submission keeps, so `.2`, `.3` (security code) and `.5` are stored too. Verified by reading GF 3.1.2 source, not by writing to a site. `EntriesValidator.assertSensitiveValues` therefore refuses, on `gf_create_entry` and `gf_update_entry` only, an unmasked `.1`, any non-empty `.2`/`.3`/`.5`, and a non-empty password. A value passes if it is empty or a mask (X, x, `*`, a bullet, spaces, hyphens) plus at most four trailing ASCII digits; it is a whitelist so a real number cannot pass by looking masked. `.4` (card type) is not refused: it holds a type name, no secret. The submission tools are exempt on purpose: a submission is masked by GF, and refusing there would block the one safe path. Other field types with their own `get_value_save_input` (date, time, number, phone, list, file upload) normalize format, not secrecy, so they are not guarded.

15. **Gravity Forms hardcodes a block on `@example.com`, and only the submission path enforces it.** `GF_Field_Email::validate()` carries `'@example.com'` in its blocked list (`includes/fields/class-gf-field-email.php`), so `gf_submit_form_data` and the validate tools reject any address at that domain with "The email address entered is invalid." — a different string from the format error, which is the tell. `gf_create_entry` skips submission validation and stores the same address happily, so the two paths disagree and it reads as a bug in the submission tools. Use `example.org` in any submission fixture.

16. **The WP Abilities catalog is paginated and defaults to 50 per page.** `X-WP-Total` and `X-WP-TotalPages` carry the real count; page one looks like the whole catalog. `fetchFoundationEntries`/`fetchCoreEntries` in `src/abilities/loader.js` loop on `x-wp-totalpages` and are correct, but a hand-rolled `curl` against `/wp-json/wp-abilities/v1/abilities` is not — it returns 50 of however many there are, with nothing marking the truncation. A count of exactly 50 from an ad-hoc query is a prompt to read the headers, not an answer.

17. **Before adding a validation guard, check whether one already exists that nothing calls.** This codebase has repeatedly grown a second mechanism beside a correct unused one: `PositionEngine.validatePositionConfig` produced exactly the right errors and warnings while only its own tests called it; the field registry already declared `storage.type: 'compound'` while the value guard tested for `checkbox` by name; `resourceMutex` wrapped `replaceForm`'s write while the read-modify-write around it was unprotected; and `isFieldKey` and the core-entry-key set each existed twice with the copies drifted apart. Grep for the concept before writing the check, and wire up what is there.

## Bench (`bench/`) — target + running gotchas

- **Don't let the bench hit a REMOTE site.** `config.mjs` `resolveTarget()` reads `GRAVITY_FORMS_TEST_BASE_URL` BEFORE `GRAVITY_FORMS_BASE_URL`, and the machine's shell env (`~/.monokit/.env`) sets `GRAVITY_FORMS_TEST_*` to a remote `*.try.gravitykit.com` site. So setting only `GRAVITY_FORMS_BASE_URL` silently runs the bench against that REMOTE site — and write tasks (create/patch) would create data there. Either use `--mint` (self-contained siteminter target; ignores the env) or pin ALL of `GRAVITY_FORMS_TEST_BASE_URL`/`_CONSUMER_KEY`/`_CONSUMER_SECRET` + `GRAVITYKIT_WP_URL`/`_USERNAME`/`_APP_PASSWORD` to your local site. [2026-07]
- **A minted site needs GF REST v2 enabled for `gf_*` + the grader's GF calls** (`gravityformsaddon_gravityformswebapi_settings.enabled=1`). `--mint`'s `provisionSite` sets it; a hand-minted siteminter site does NOT (forms endpoint 404s until you flip it). [2026-07]
- **Bench any product, not just GravityView:** `BENCH_PLUGINS=<GF>,<Foundation>,<product>` (absolute paths) overrides the minted plugin list. GravityCharts abilities: `BENCH_PLUGINS=…/gravityforms,…/Foundation,…/gravitycharts BENCH_SITE=gcbench node bench/run.mjs --mint --keep --task charts`. PHP is symlinked, so ability refinements go live on the kept site with no re-mint. [2026-07]
- **The grader's `client.ability(name,input)` returns `{status, data}`** — read the ability payload at `.data` (e.g. `res.data.charts`), and its data-point objects can be `{value,label,x}`, not bare numbers. [2026-07]

## Packaging

What ships to npm is governed solely by the **`files` allowlist** in `package.json` — there is intentionally **no `.npmignore`** (with a `files` field present npm ignores it, so keeping one is misleading). Allowlist, not denylist: a new file ships only if it matches `files`.

- **Ships:** `src/` (runtime), `mcp.json`, `.env.example`, `README.md`, `LICENSE`, `CLAUDE.md`, `AGENTS.md`.
- **Excluded by omission:** `test/` (tests are top-level, not under `src/`), `scripts/` (dev tooling), `.github/`, `package-lock.json`.
- **`npm run lint:package`** runs [publint](https://publint.dev) to validate package correctness; **`npm run lint:docs`** runs the offline doc-freshness guard (`scripts/check-docs.mjs`). **`prepublishOnly`** runs the offline test suites + both linters, so a broken, mis-packaged, or stale-documented build can't be published. It deliberately omits the live integration test (`npm test`) to avoid hitting a real site during publish.
- **Verify before publishing:** `npm pack --dry-run` lists exactly what will ship.

## Releasing

**Every version tag MUST include a CHANGELOG.md update.** Follow this checklist:

1. **Update `CHANGELOG.md`** — add a new `## [X.Y.Z] - YYYY-MM-DD` section with all changes since the last release. Follow [Keep a Changelog](https://keepachangelog.com/) format (Added, Changed, Fixed, Removed).
2. **Bump `version` in `package.json`, `manifest.json` AND `mcp.json`** — all three are
   enforced, in three different places: a unit test compares `mcp.json` to `package.json`
   (Bug #23), `scripts/build-mcpb.mjs` throws when `manifest.json` disagrees, and npm
   publishes whatever `package.json` says. Missing one fails at a different stage each time.
3. **Update version in `AGENTS.md`** (Project Identity → Package line)
4. **Add link** at bottom of `CHANGELOG.md`: `[X.Y.Z]: https://github.com/GravityKit/MCP/releases/tag/vX.Y.Z`
5. **Commit**: `git commit -m "chore(release): bump version to X.Y.Z"`
6. **Tag**: `git tag -a vX.Y.Z -m "vX.Y.Z"` — every shipped tag in this repo is annotated; a bare `git tag vX.Y.Z` makes a lightweight one that `git describe` treats differently.
7. **Push**: `git push origin main --tags`. **Pushing a `v*` tag IS the release** — `.github/workflows/publish.yml` triggers on it and publishes to npm over OIDC trusted publishing (no token), then creates the GitHub Release with the `.mcpb` assets. Its version guard makes a re-tag a no-op, so the irreversible step is npm accepting the version, not the tag.

Skipping any step (especially CHANGELOG) leaves the release history incomplete.

**A green publish run is not a published package.** npm answers the publish with "Your package is being processed and may take a few minutes to become available", so a registry check straight after the workflow goes green returns the previous `latest` and a 404 for the new tarball. Confirm with `curl -s https://registry.npmjs.org/@gravitykit%2Fmcp` and poll until `dist-tags.latest` moves; the tarball URL lags the metadata by longer still. Read the publish step's log for `+ @gravitykit/mcp@<version>` to know the publish itself succeeded.

**Before tagging:**
- Run **`npm run lint:docs`** — the offline doc-freshness guard (repo-map coverage, tool/field counts, no line citations). `prepublishOnly` runs it too.
- Run **`npm run verify:tool-names` against a live site** — the `gv_*` tools are generated from the installed GravityView/Foundation Abilities catalog, so a catalog rename can silently leave the server `instructions` string, README, or the demo referencing tools that no longer exist. The script cross-checks every `gf_`/`gv_` name in prose against what the server registers and exits non-zero on a mismatch. Needs WordPress credentials (see GravityKit Environment). Dev-only — not shipped in the npm package.
- Run **`npm run bench` — the AI release gate** (`bench/`). It drives the whole flow (forms/entries/views/fields/widgets/search/grid CRUD) through a **small model** (`claude-haiku-4-5`) over the MCP and exits non-zero if any task falls below the success threshold. A small model failing means the tool surface is too hard for an agent to use — fix descriptions/schemas/errors, not the gate. Needs the `claude` CLI + a `GRAVITY_FORMS_TEST_*`/`GRAVITY_FORMS_*` site running the code under test; slow + token-costly, so it's a release gate, not per-commit CI. Dev-only — not shipped.

## Related Resources

- **CLAUDE.md** — Claude Code entry point; re-exports this file via `@AGENTS.md`
- **README.md** — User-facing setup and usage guide
- **.env.example** — Complete environment variable reference
- **mcp.json** — MCP manifest (tool catalog, auth requirements)
- [Gravity Forms REST API v2 docs](https://docs.gravityforms.com/rest-api-v2/)
- [MCP SDK docs](https://modelcontextprotocol.io)
