#!/usr/bin/env node

/**
 * Gravity MCP Server
 * Model Context Protocol server for Gravity Forms
 * Tools for forms, entries, and add-ons
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import GravityFormsClient from './gravity-forms-client.js';
import { createFieldOperations, fieldOperationHandlers, fieldOperationTools } from './field-operations/index.js';
import fieldRegistry from './field-definitions/field-registry.js';
import FieldAwareValidator from './config/field-validation.js';
import logger from './utils/logger.js';
import { sanitize } from './utils/sanitize.js';
import { stripEmpty, stripEntryMetaFromResponse, abilityToolResult } from './utils/compact.js';
import { WordPressClient } from './wp-client.js';
import { loadAbilitiesAsTools } from './abilities/loader.js';
import { runPlaneInit, buildToolList, classifyAbilityCall, resolveAbilitiesListTimeoutMs, stripControlParams, parseAllowDestructive, abilitiesStatusNote } from './server-runtime.js';
import { canAskPerson, hideApprovalInput, runWithApproval, takesApproval } from './approval.js';
import { VERSION } from './version.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables:
// 	1. Current working directory first
dotenv.config({ path: join(process.cwd(), '.env') });
// 	2. Gravity MCP project directory
dotenv.config({ path: join(__dirname, '..', '.env') });

// Initialize the MCP server
const server = new Server(
  {
    name: 'gravitykit-mcp',
    version: VERSION
  },
  {
    capabilities: {
      tools: { listChanged: true }
    },
    instructions: 'GravityKit MCP. Two tool sources:\n- gf_*: Gravity Forms (forms, entries, feeds, notifications, fields). Present whenever the Gravity Forms REST credentials work.\n- Every other prefix (gv_* GravityView, gmig_* GravityMigrate, ...): built from the site\'s GravityKit Foundation abilities catalog, only for active products. Read the tool list; never assume a product. gk_reload_abilities refreshes the catalog and reports which abilities did NOT become tools, and why.\n\nEach tool\'s description and inputSchema are the reference. Discover with *_list and *_get before writing. Run a dry run before its write where one exists (gmig_migration_analyze, then gmig_migration_run).\n\nGravityView:\n- Discovery: gv_views_list, gv_layouts_list, gv_widgets_list, gv_available_fields_get. On newer versions, gv_views_list with form_id also returns the form\'s fields, which fields can be Live Filters, and what each View on that form does (member editing, approval, pages it is on).\n- For a new View, prefer one gv_view_create call with fields, `search` (the gv_search_bar_add shape) and `facets` (Live Filters). Include only inputs in its inputSchema.\n- Live Filters need GravityView Pro. Never store Live Filters in template_settings, even if the call succeeds.\n- If no Live Filters tool is listed, keep all search fields in the search bar and omit `facets`. Asked for Live Filters, answer without searching other tools: explain that they require GravityView Pro and are unavailable here. Offer the search bar.\n- When available, prefer Live Filters (a sidebar with counts) for fields with set choices (Drop Down, Radio Buttons, Checkboxes, Multi Select). For existing Views or when gv_view_create lacks `facets`, use the Live Filters tools, then set enabled: true.\n- Search bar alone: gv_search_bar_add with a View id and fields[] of {field_id, input?} creates the search_bar and its fields in one call.\n- Search fields in one row: set the position bucket\'s area_settings.layout to "row", NOT the widget\'s search_layout (it saves but arranges nothing): (1) gv_view_config_get, copy the search_bar widget\'s full search_fields_section; (2) gv_view_widget_patch that widget\'s area+slot with settings={"search_fields_section": <the copied section with every existing field, and "layout": "row" plus "search_columns": "0" in the "area_settings" of the position bucket holding the fields, keeping its other area_settings keys; add the object when the bucket has none>}. search_columns "0" (Auto) puts fields side by side and wraps only those that do not fit; a number N puts exactly N fields per line. gv_view_widget_patch replaces search_fields_section wholesale; any field left out is lost.'
  }
);

// Global client instance
let gravityFormsClient = null;
let fieldOperations = null;
let fieldValidator = null;
let wpClient = null;
// Auto-generated from the WordPress Abilities API (Foundation catalog
// first, WP core fallback). Populated by initializeClient(). This is
// the ONLY source of gv_* tools — when no catalog is reachable (older
// WP, plugin off), these stay null, gv_* tools are absent from
// tools/list, and every gv_* call retries the load (self-healing).
let abilityToolDefinitions = null;
let abilityToolHandlers = null;
// Why abilities did not become tools, and which catalog answered. Reported by
// gk_reload_abilities: these were stderr-only, which nobody running a client reads.
let abilityDiagnostics = { source: null, skipped: [] };
// In-flight catalog fetch. Single-flight: concurrent callers share the
// same promise. On rejection it's cleared so a later call retries —
// covers transient cert / network / WP-not-yet-booted failures without
// requiring an MCP process restart. Retries are bounded by a cooldown
// so Foundation-less sites (gf_* only) don't pay two failed requests
// on every tools/list forever; gk_reload_abilities bypasses it.
let abilitiesLoadPromise = null;
let abilitiesFailedAt = 0;
const ABILITIES_RETRY_COOLDOWN_MS = 60_000;

/**
 * Initialize the two independent capability planes.
 *
 * Plane A — Gravity Forms: static gf_* tools over GF REST v2. Works on
 * any Gravity Forms site; requires only GRAVITY_FORMS_* credentials.
 *
 * Plane B — GravityKit abilities: dynamic tools from the Foundation
 * catalog (all GravityKit products) with WP-core fallback. Requires a
 * WordPress app password (or the GF credential fallback) and lights up
 * only when Foundation is active on the site.
 *
 * Each plane initializes independently and degrades independently —
 * a GF-only site gets the full gf_* surface with no abilities, and a
 * GravityKit site without GF REST keys still gets abilities. Failed
 * planes retry on later calls, bounded by a cooldown.
 *
 * @throws when NEITHER plane has usable credentials.
 */
const INIT_RETRY_COOLDOWN_MS = 60_000;
let gfPlaneFailedAt = 0;
let wpPlaneFailedAt = 0;

async function initializeClient() {
  // WP plane starts first (synchronous) so the GF REST probe can't gate it;
  // runPlaneInit throws only when neither plane has usable credentials.
  await runPlaneInit({
    initGravityFormsPlane: initializeGravityFormsPlane,
    initWordPressPlane: initializeWordPressPlane,
  });
  return true;
}

async function initializeGravityFormsPlane() {
  if (gravityFormsClient) return true;
  if (Date.now() - gfPlaneFailedAt < INIT_RETRY_COOLDOWN_MS) return false;

  try {
    const client = new GravityFormsClient(process.env);
    const validation = await client.initialize();

    if (!validation.available) {
      throw new Error(validation.error);
    }

    gravityFormsClient = client;
    fieldValidator = new FieldAwareValidator();
    fieldOperations = createFieldOperations(
      gravityFormsClient,
      fieldRegistry,
      fieldValidator
    );

    logger.info('✅ Gravity Forms client initialized — gf_* tools available');
    return true;
  } catch (gfError) {
    gfPlaneFailedAt = Date.now();
    logger.warn(`⚠️  Gravity Forms client unavailable: ${gfError.message} — gf_* tools disabled (will retry)`);
    return false;
  }
}

function initializeWordPressPlane() {
  if (wpClient) return true;
  if (Date.now() - wpPlaneFailedAt < INIT_RETRY_COOLDOWN_MS) return false;

  try {
    // WordPress client — the authenticated transport to the WP root
    // (Foundation catalog + WP core Abilities API). Credentials and
    // base URL are resolved independently of the GF REST endpoint,
    // with fallback to GRAVITY_FORMS_* so single-WP-install setups
    // don't need to mint two separate credentials.
    wpClient = new WordPressClient(process.env);
    logger.info('✅ WordPress client initialized — loading GravityKit abilities');

    // Both planes serve one session, and only GRAVITYKIT_WP_URL can send them to
    // different hosts. When it has, a product-tool write lands on a site the
    // gf_* reads never saw, so say which is which before anything runs.
    if (wpClient.hostMismatch) {
      logger.warn(`⚠️  Split target: GravityKit product tools act on ${wpClient.hostMismatch.abilities_site}, Gravity Forms tools on ${wpClient.hostMismatch.gravity_forms_site}. Unset GRAVITYKIT_WP_URL to put both on the Gravity Forms site.`);
    }

    // Fire-and-forget: kick off the abilities catalog fetch in the
    // background so MCP startup is fast. ListTools awaits up to 2s
    // for it; per-call self-heal and gk_reload_abilities retry later.
    ensureAbilitiesLoaded();
    return true;
  } catch (wpError) {
    wpPlaneFailedAt = Date.now();
    wpClient = null;
    logger.warn(`⚠️  WordPress client unavailable: ${wpError.message} — abilities tools disabled (will retry)`);
    return false;
  }
}

/**
 * Idempotent + self-healing loader for the WordPress Abilities API
 * catalog. Single-flight (concurrent callers share a promise), with
 * a per-call optional timeout (used by ListTools so a slow / down WP
 * doesn't hang the tool list at startup). On rejection the cached
 * promise is cleared so the NEXT call retries — sleep/wake, cert
 * mid-fix, valet still booting all self-heal on the next gv_* call.
 *
 * Side effects on success:
 *   - populates `abilityToolDefinitions` + `abilityToolHandlers`
 *   - emits `notifications/tools/list_changed` so MCP clients refetch
 *
 * @param {Object}   [opts]
 * @param {boolean}  [opts.force]      Discard cached state and reload.
 * @param {number}   [opts.timeoutMs]  Cap the await; the load itself
 *                                     keeps running in the background
 *                                     after the timeout fires.
 */
async function ensureAbilitiesLoaded({ force = false, timeoutMs } = {}) {
  if (!wpClient) return;
  if (force) {
    abilityToolDefinitions = null;
    abilityToolHandlers = null;
    abilitiesLoadPromise = null;
    abilitiesFailedAt = 0;
  }
  if (abilityToolDefinitions) return;
  if (!abilitiesLoadPromise && Date.now() - abilitiesFailedAt < ABILITIES_RETRY_COOLDOWN_MS) return;
  if (!abilitiesLoadPromise) {
    abilitiesLoadPromise = loadAbilitiesAsTools(wpClient, {
      reservedNames: RESERVED_TOOL_NAMES,
      // Same env gate the static gf_delete_* tools honor — destructive
      // ability tools (gv_view_delete, …) must not be easier to run.
      allowDelete: process.env.GRAVITY_FORMS_ALLOW_DELETE === 'true',
      // Comma-separated: "all", a product prefix (gv, gmig, gf), or an exact
      // tool name. Lets a Migrate user permit a bundle import without also
      // permitting every View delete, which the single boolean could not.
      allowDestructive: parseAllowDestructive(process.env.GRAVITYKIT_MCP_ALLOW_DESTRUCTIVE),
      // Fired when a call fails the way a stale catalog fails. Refetch in the
      // background so the next call holds the site's current schema; the call
      // that noticed still fails, with the reason said out loud.
      onStaleCatalog: () => {
        ensureAbilitiesLoaded({ force: true }).catch(() => {});
      },
      // Documented as GRAVITY_FORMS_MAX_RETRIES long before anything read it.
      maxRetries: parseInt(process.env.GRAVITY_FORMS_MAX_RETRIES, 10) >= 0
        ? parseInt(process.env.GRAVITY_FORMS_MAX_RETRIES, 10)
        : 2,
    })
      .then(({ definitions, handlers, count, source, skipped }) => {
        abilityToolDefinitions = definitions;
        abilityToolHandlers = handlers;
        abilityDiagnostics = { source, skipped: skipped || [] };
        const sourceLabel = source === 'foundation-catalog' ? 'gravitykit/v1 catalog' : '/wp-abilities/v1';
        logger.info(`✅ Loaded ${count} GravityKit abilities from ${sourceLabel}`);
        // Tell connected MCP clients to refetch the tool list so the
        // freshly loaded ability tools and their schemas land in the
        // client's cached catalogue.
        server.sendToolListChanged().catch((err) => {
          logger.warn(`tools/list_changed notification failed: ${err.message}`);
        });
      })
      .catch((err) => {
        logger.warn(`⚠️  Abilities API catalog unavailable: ${err.message} — abilities tools unavailable until a catalog is reachable (next retry after cooldown, or gk_reload_abilities)`);
        abilitiesFailedAt = Date.now();
        abilitiesLoadPromise = null; // clear so a later call retries
        throw err;
      });
  }
  if (timeoutMs) {
    await Promise.race([
      abilitiesLoadPromise.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } else {
    await abilitiesLoadPromise.catch(() => {});
  }
}

/**
 * Recursively strip null and empty string values from objects/arrays. `false` is
 * preserved: `is_active: false` is a value, not noise.
 * Reduces token usage by removing empty field values and absent meta keys.
 */
/**
 * Create standard error response
 */
function createErrorResponse(message, details = null) {
  return {
    content: [
      {
        type: "text",
        text: `Error: ${message}${details ? `\nDetails: ${JSON.stringify(details)}` : ''}`
      }
    ],
    isError: true
  };
}

/**
 * Wrap async handler with error handling and response compaction.
 * @param {Function} handler - async function returning result object
 * @param {object} params - tool params; if compact !== false, strips null/empty/false values
 */
function wrapHandler(handler, params = {}) {
  return async () => {
    if (!gravityFormsClient) {
      return createErrorResponse('Gravity Forms client not initialized');
    }

    try {
      const result = await handler();
      const output = params.compact !== false ? stripEmpty(result) : result;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(output)
          }
        ]
      };
    } catch (error) {
      const safeDetails = error.details ? sanitize(error.details) : undefined;
      logger.error(`Tool error: ${error.message}`);
      return createErrorResponse(error.message, safeDetails);
    }
  };
}

/**
 * Variant of wrapHandler for gv_* tools. Differs in two ways:
 *   - Checks wpClient (not gravityFormsClient).
 *   - Surfaces the inspector REST envelope (`{ code, message, data }`)
 *     so the agent sees `gv_rest_invalid_template` etc. instead of a
 *     generic "Request failed with status code 400". The inspector's
 *     errors are designed for AI consumption — preserve them.
 */
function wrapViewHandler(handler, params = {}) {
  return async () => {
    if (!wpClient) {
      return createErrorResponse('GravityView client not initialized');
    }
    try {
      const result = await handler();
      return abilityToolResult(result, params);
    } catch (error) {
      // Axios errors carry response.data — when the server speaks
      // the inspector REST envelope, that's the most useful payload.
      const restBody = error?.response?.data;
      const status = error?.response?.status;
      const message = restBody?.message || error.message;
      const details = restBody
        ? { status, code: restBody.code, data: sanitize(restBody.data) }
        : undefined;
      logger.error(`gv_* tool error: ${message}${status ? ` (HTTP ${status})` : ''}`);
      return createErrorResponse(message, details);
    }
  };
}

// People read and think before they answer; the SDK's default is 60 seconds.
const APPROVAL_TIMEOUT_MS = 10 * 60_000;

/**
 * Runs an ability tool. A change the site wants a person to approve is put to them directly
 * when the client can show a prompt.
 */
function callAbility(name, input, signal) {
  const handler = abilityToolHandlers[name];
  const definition = abilityToolDefinitions?.find((tool) => tool.name === name);
  const asksPerson = takesApproval(definition) && canAskPerson(server.getClientCapabilities());
  if (!asksPerson) return handler(input);

  return runWithApproval({
    input,
    call: handler,
    ask: (message) => server.elicitInput(
      { message, requestedSchema: { type: 'object', properties: {} } },
      { signal, timeout: APPROVAL_TIMEOUT_MS }
    ),
  });
}

// =================================
// FORMS MANAGEMENT TOOLS (6)
// =================================

// Static Gravity Forms tool definitions (Plane A — works on any GF site,
// no Foundation required). These names are the released contract; the
// abilities loader treats them as reserved so a future catalog-served
// gk-gravity-forms ability can never shadow them.
const GF_TOOL_DEFINITIONS = [
  // Forms Management (6 tools)
  {
    name: 'gf_list_forms',
    description: 'List this site\'s active forms, by title. Trashed and inactive forms are left out unless their ids are named in `include`, which fetches those forms whatever their state. Gravity Forms returns every matching form at once: this endpoint has no search and no paging, so narrow the result with `include` or filter what comes back. per_page, page, status, active, exclude and search are refused.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        include: {
          type: 'array',
          items: { type: 'number' },
          description: 'Form ids to fetch instead of listing. These are returned even when inactive or trashed.'
        },
        compact: { type: 'boolean', description: 'Strip empty and null values from the response. Set false for the raw payload.', default: true }
      }
    }
  },
  {
    name: 'gf_get_form',
    description: 'Get a form by ID with full field configuration.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' },
        compact: { type: 'boolean', description: 'Return raw uncompacted data', default: true }
      },
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },
  {
    name: 'gf_create_form',
    description: 'Create a new form',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Form title' },
        description: { type: 'string', description: 'Form description' },
        fields: {
          type: 'array',
          description: 'Array of field objects',
          items: { type: 'object' }
        },
        button: { type: 'object', description: 'Submit button settings' },
        confirmations: { type: 'object', description: 'Confirmations keyed by id. A member with no id gets its key as id (a generated id if the key is empty or taken); reported in assigned_ids when generated' },
        notifications: { type: 'object', description: 'Notifications keyed by id. A member with no id gets its key as id (a generated id if the key is empty or taken); one with no event fires on form_submission' },
        is_active: { type: 'boolean', description: 'Form active state' }
      },
      required: ['title']
    }
  },
  {
    name: 'gf_update_form',
    description: 'Update a form. Keys you omit are kept, but a fields, confirmations, notifications, button or other nested object you send REPLACES the stored one whole. A call that would drop stored keys (a field, a confirmation, a notification event) is refused and names them, unless replace lists that property. To change one field use gf_update_field. A stored checkbox sent with different choices gets its inputs renumbered by position (a new field gets them too); a warning says when that leaves saved entry values under old numbers.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' },
        title: { type: 'string', description: 'Form title' },
        description: { type: 'string', description: 'Form description' },
        fields: {
          type: 'array',
          description: 'Array of field objects',
          items: { type: 'object' }
        },
        button: { type: 'object', description: 'Submit button settings' },
        confirmations: { type: 'object', description: 'Confirmations keyed by id. A member with no id gets its key as id (a generated id if the key is empty or taken); reported in assigned_ids when generated' },
        notifications: { type: 'object', description: 'Notifications keyed by id. A member with no id gets its key as id (a generated id if the key is empty or taken); one with no event fires on form_submission' },
        is_active: { type: 'boolean', description: 'Form active state' },
        replace: { type: 'array', items: { type: 'string' }, description: 'Properties allowed to drop stored keys they omit, e.g. ["confirmations"]' }
      },
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },
  {
    name: 'gf_delete_form',
    description: 'Delete a form. Defaults to Trash (recoverable) — proceed with the default; do NOT pause to ask the user trash-vs-permanent. Set force=true only if the user explicitly asks to permanently delete. (Requires ALLOW_DELETE=true.)',
    annotations: { destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' },
        force: { type: 'boolean', description: 'Permanently delete instead of moving to Trash. Default false (Trash, recoverable).' }
      },
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },
  {
    name: 'gf_validate_form',
    description: 'Validate form input. Pass field values as top-level input_N keys (e.g. input_1, input_2; sub-inputs input_1_3). `field_values` is refused: it does nothing on this path.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' }
      },
      additionalProperties: true,
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },

  // Entries Management (5 tools)
  {
    name: 'gf_list_entries',
    description: 'List/search entries with filtering, sorting, and pagination. Paging goes inside `paging` (page_size, plus current_page or offset); a top-level page, per_page or offset is refused. Returns 10 entries unless page_size says otherwise.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        form_ids: {
          type: 'array',
          items: { type: 'number' },
          description: 'Filter by form IDs (or pass form_id for a single form)'
        },
        form_id: {
          type: 'number',
          description: 'Filter by a single form ID. Same as form_ids: [form_id]. Omit both to list entries from every form.'
        },
        include: {
          type: 'array',
          items: { type: 'number' },
          description: 'Entry IDs to include'
        },
        exclude: {
          type: 'array',
          items: { type: 'number' },
          description: 'Entry IDs to exclude'
        },
        status: {
          type: 'string',
          enum: ['active', 'spam', 'trash'],
          description: 'Entry status'
        },
        search: {
          type: 'object',
          properties: {
            field_filters: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  value: { type: 'string' },
                  operator: {
                    type: 'string',
                    enum: ['=', 'IS', 'CONTAINS', 'IS NOT', 'ISNOT', '<>', 'LIKE', 'NOT IN', 'NOTIN', 'IN', '>', '<', '>=', '<=']
                  }
                }
              }
            },
            mode: {
              type: 'string',
              enum: ['any', 'all'],
              description: 'Search mode'
            }
          }
        },
        sorting: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            direction: {
              type: 'string',
              enum: ['asc', 'desc', 'ASC', 'DESC']
            },
            is_numeric: { type: 'boolean', description: 'Sort key numerically' }
          }
        },
        paging: {
          type: 'object',
          properties: {
            page_size: { type: 'number' },
            current_page: { type: 'number' },
            offset: { type: 'integer', description: 'Entry offset' }
          }
        },
        compact: { type: 'boolean', description: 'Return raw uncompacted data', default: true }
      }
    }
  },
  {
    name: 'gf_get_entry',
    description: 'Get an entry by ID with field labels.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Entry ID (or pass entry_id)' },
        entry_id: { type: 'number', description: 'Entry ID (or pass id)' },
        compact: { type: 'boolean', description: 'Return raw uncompacted data', default: true }
      },
      anyOf: [{ required: ['id'] }, { required: ['entry_id'] }]
    }
  },
  {
    name: 'gf_create_entry',
    description: 'Create an entry. Put field values at the top level beside form_id ("1": "Ada", "6.3": "Oslo"), never nested under "entry". A numeric key naming no field on the form is refused. Any other key (entry meta such as is_approved) is passed through, and ignored_keys lists the ones Gravity Forms did not store. An array or object for a field that holds one value is refused. Returns the entry as stored. A scalar under a checkbox\'s own key is refused (name an input, "4.1": "p", or send an array). So is any value under the key of a name, address, consent, credit card or chained select field: name the input ("10.1": "1 Main St"). A checkbox array is expanded to the field\'s inputs (refused when the field has none, or a value matches no choice); a multiselect array is sent as an array.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        form_id: { type: 'number', description: 'Form ID' },
        created_by: { type: 'number', description: 'Creator user ID' },
        status: {
          type: 'string',
          enum: ['active', 'spam', 'trash'],
          description: 'Entry status'
        },
        date_created: { type: 'string', description: 'UTC, as "YYYY-MM-DD HH:MM:SS" (the format gf_get_entry returns, so a value read from an entry can be written back). ISO 8601 with a Z or offset (2026-01-01T02:30:00+02:00) is also accepted and converted to UTC. A timestamp with no zone is refused.' },
        date_updated: { type: 'string', description: 'UTC, as "YYYY-MM-DD HH:MM:SS" (the format gf_get_entry returns, so a value read from an entry can be written back). ISO 8601 with a Z or offset (2026-01-01T02:30:00+02:00) is also accepted and converted to UTC. A timestamp with no zone is refused.' }
      },
      additionalProperties: true,
      required: ['form_id']
    }
  },
  {
    name: 'gf_update_entry',
    description: 'Update an entry. Put field values at the top level beside id, never nested under "entry". A numeric key naming no field on the form is refused. Any other key (entry meta such as is_approved) is passed through, and ignored_keys lists the ones Gravity Forms did not store. An array or object for a field that holds one value is refused. A scalar under a checkbox\'s own key is refused (name an input, "4.1": "p", or send an array). So is any value under the key of a name, address, consent, credit card or chained select field: name the input ("10.1": "1 Main St"). A checkbox array is expanded to the field\'s inputs (refused when the field has none, or a value matches no choice); a multiselect array is sent as an array; unmentioned fields preserved.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Entry ID (or pass entry_id)' },
        entry_id: { type: 'number', description: 'Entry ID (or pass id)' },
        status: {
          type: 'string',
          enum: ['active', 'spam', 'trash'],
          description: 'Entry status'
        },
        date_created: { type: 'string', description: 'UTC, as "YYYY-MM-DD HH:MM:SS" (the format gf_get_entry returns, so a value read from an entry can be written back). ISO 8601 with a Z or offset (2026-01-01T02:30:00+02:00) is also accepted and converted to UTC. A timestamp with no zone is refused.' },
        date_updated: { type: 'string', description: 'UTC, as "YYYY-MM-DD HH:MM:SS" (the format gf_get_entry returns, so a value read from an entry can be written back). ISO 8601 with a Z or offset (2026-01-01T02:30:00+02:00) is also accepted and converted to UTC. A timestamp with no zone is refused.' }
      },
      additionalProperties: true,
      anyOf: [{ required: ['id'] }, { required: ['entry_id'] }]
    }
  },
  {
    name: 'gf_delete_entry',
    description: 'Delete an entry. Defaults to Trash (recoverable) — proceed with the default; do NOT pause to ask the user trash-vs-permanent. Set force=true only if the user explicitly asks to permanently delete. (Requires ALLOW_DELETE=true.)',
    annotations: { destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Entry ID (or pass entry_id)' },
        entry_id: { type: 'number', description: 'Entry ID (or pass id)' },
        force: { type: 'boolean', description: 'Permanently delete instead of moving to Trash. Default false (Trash, recoverable).' }
      },
      anyOf: [{ required: ['id'] }, { required: ['entry_id'] }]
    }
  },

  // Form Submissions (2 tools)
  {
    name: 'gf_submit_form_data',
    description: 'Submit form data — runs the full pipeline (validation, notifications, confirmations, feeds/payment). Field values go as top-level input_N keys (e.g. input_1: "Ada", input_2; sub-inputs input_1_3) — a call with none is rejected. `field_values` is refused: it does nothing on this path. A scalar under a checkbox\'s input_N is refused. So is any value under input_N of a name, address, consent, credit card or chained select field: use input_N_M. A checkbox array under input_N is expanded to input_N_M; an array for a field that holds one value (radio, dropdown, text) is refused.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' }
      },
      additionalProperties: true,
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },
  {
    name: 'gf_validate_submission',
    description: 'Validate submission without processing. Field values go as top-level input_N keys, the same as gf_submit_form_data. `field_values` is refused: it does nothing on this path.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Form ID (or pass form_id)' },
        form_id: { type: 'number', description: 'Form ID (or pass id)' }
      },
      additionalProperties: true,
      anyOf: [{ required: ['id'] }, { required: ['form_id'] }]
    }
  },

  // Notifications (1 tool)
  {
    name: 'gf_send_notifications',
    description: 'Send notifications for an entry. sent is false when Gravity Forms sent none, with a reason (usually: no notification on the form has the requested event). notifications_sent lists what Gravity Forms handed to its sender; it skips an inactive notification, or one whose conditional logic is not met, without reporting it. Recipients, sender and reply-to come from the notification\'s own settings; to, from and reply_to are refused.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        entry_id: { type: 'number', description: 'Entry ID' },
        form_id: { type: 'number', description: 'Optional. Checked against the entry\'s own form; a mismatch is refused and nothing is sent. Gravity Forms derives the form from the entry.' },
        notification_ids: {
          type: 'array',
          items: { type: 'string', description: 'A non-empty notification id' },
          description: 'Notification IDs to send (omit to send all for the event)'
        },
        event: {
          type: 'string',
          description: 'Notification event (default: form_submission)'
        }
      },
      required: ['entry_id']
    }
  },

  // Add-on Feeds (7 tools)
  {
    name: 'gf_list_feeds',
    description: 'List ACTIVE feeds only. Filter by form_id and/or addon slug. Gravity Forms filters this endpoint to is_active=1 and reads no parameter to widen it, so a feed with is_active false is absent here and its absence does not mean it was never created. Read one by id with gf_get_feed, which does return an inactive feed.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        addon: { type: 'string', description: 'Addon slug' },
        form_id: { type: 'number', description: 'Form ID' },
        include: {
          type: 'array',
          items: { type: 'number' },
          description: 'Feed IDs to limit the result set to'
        },
        compact: { type: 'boolean', description: 'Return raw uncompacted data', default: true }
      }
    }
  },
  {
    name: 'gf_get_feed',
    description: 'Get a feed by ID.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Feed ID' },
        compact: { type: 'boolean', description: 'Return raw uncompacted data', default: true }
      },
      required: ['id']
    }
  },
  // gf_list_form_feeds removed — gf_list_feeds with form_id does the same thing
  // and also supports addon filtering. Kept listFormFeeds() client method for
  // backwards compatibility but no longer exposed as a tool.
  {
    name: 'gf_create_feed',
    description: 'Create a feed. is_active false is honored, and a feed created that way does not appear in gf_list_feeds, which Gravity Forms limits to active feeds — confirm it with gf_get_feed on the id returned here.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        addon_slug: { type: 'string', description: 'Add-on slug' },
        form_id: { type: 'number', description: 'Form ID' },
        is_active: { type: 'boolean', description: 'Feed active state' },
        meta: { type: 'object', description: 'Feed config' }
      },
      required: ['addon_slug', 'form_id', 'meta']
    }
  },
  {
    name: 'gf_update_feed',
    description: 'Update a feed. A meta you send REPLACES the stored meta whole (other top-level properties are kept). A meta that omits stored keys is refused and names them, unless replace includes "meta". To change only some meta keys use gf_patch_feed.',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Feed ID' },
        is_active: { type: 'boolean', description: 'Feed active state' },
        meta: { type: 'object', description: 'Feed config; replaces the stored meta whole' },
        replace: { type: 'array', items: { type: 'string' }, description: 'Properties allowed to drop stored keys they omit, e.g. ["meta"]' }
      },
      required: ['id']
    }
  },
  {
    name: 'gf_patch_feed',
    description: 'Patch a feed (partial update): only the meta keys you send change; the rest are kept',
    annotations: { idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Feed ID' },
        is_active: { type: 'boolean', description: 'Feed active state' },
        meta: { type: 'object', description: 'Feed config' }
      },
      required: ['id']
    }
  },
  {
    name: 'gf_delete_feed',
    description: 'Delete a feed (requires ALLOW_DELETE=true)',
    annotations: { destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Feed ID' }
      },
      required: ['id']
    }
  },

  // Field Filters (1 tool)
  {
    name: 'gf_get_field_filters',
    description: 'Get field filters for form',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        form_id: { type: 'number', description: 'Form ID' }
      },
      required: ['form_id']
    }
  },

  // Results (1 tool)
  {
    name: 'gf_get_results',
    description: 'Get quiz/poll/survey results. Optional search narrows which entries are aggregated.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        form_id: { type: 'number', description: 'Form ID' },
        search: {
          type: 'object',
          description: 'Entry search criteria (same shape as gf_list_entries search)',
          properties: {
            field_filters: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  value: { type: 'string' },
                  operator: {
                    type: 'string',
                    enum: ['=', 'IS', 'CONTAINS', 'IS NOT', 'ISNOT', '<>', 'LIKE', 'NOT IN', 'NOTIN', 'IN', '>', '<', '>=', '<=']
                  }
                }
              }
            },
            mode: { type: 'string', enum: ['all', 'any'] },
            start_date: { type: 'string', description: 'YYYY-MM-DD' },
            end_date: { type: 'string', description: 'YYYY-MM-DD' }
          }
        }
      },
      required: ['form_id']
    }
  },
];

// Tool names the dynamic abilities pipeline must never claim.
const RESERVED_TOOL_NAMES = new Set([
  ...GF_TOOL_DEFINITIONS.map((tool) => tool.name),
  ...fieldOperationTools.map((tool) => tool.name),
  'gk_reload_abilities',
]);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  // ListTools is the FIRST request Claude fires after the MCP
  // handshake, so we lazily initialise here too — otherwise the
  // tool list goes out before initializeClient() has had a chance
  // to construct the GravityView client + start the abilities load.
  if (!gravityFormsClient || !wpClient) {
    try { await initializeClient(); } catch (_) { /* serve whatever planes are up */ }
  }
  // Best-effort wait for the abilities catalog. The default 2s covers a warm
  // cold-start (~800ms) plus headroom; if WP is genuinely unreachable the list
  // ships without gv_* tools and the next gv_* call (or gk_reload_abilities)
  // retries. Clients that read tools/list only once (no list_changed support,
  // e.g. `claude -p`) can raise GRAVITYKIT_MCP_LIST_TIMEOUT_MS so this first
  // list blocks long enough to return the complete catalog.
  await ensureAbilitiesLoaded({ timeoutMs: resolveAbilitiesListTimeoutMs() });

  // Gravity Forms tools are advertised only when that plane is live, so a
  // WP-only install never lists gf_* tools that can't run. gk_reload_abilities
  // is always present (the manual escape hatch after fixing a WP/cert issue);
  // ability tools appear once the background catalog load succeeds.
  const gkReloadDef = {
    name: 'gk_reload_abilities',
    description: 'Force a re-fetch of the WordPress Abilities API catalog and refresh the GravityKit product tool list. Use after fixing a WP / network / cert issue that prevented the eager background load from succeeding at MCP startup.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  };
  return {
    tools: buildToolList({
      gfReady: !!gravityFormsClient,
      gfToolDefs: GF_TOOL_DEFINITIONS,
      fieldOpTools: fieldOperationTools,
      abilityDefs: canAskPerson(server.getClientCapabilities()) ? hideApprovalInput(abilityToolDefinitions) : abilityToolDefinitions,
      gkReloadDef,
    })
  };
});

// =================================
// TOOL HANDLERS
// =================================

// Forms Management Handlers
server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const { name, arguments: params } = request.params;
  // `params` keeps the control flags for wrapHandler (compact); `input` is
  // what goes to the site — control params must never reach WordPress
  // (a leaked `compact` persisted into saved form meta on gf_update_form).
  const input = stripControlParams(params);

  // Ensure capability planes are initialized. Per-plane failures
  // surface as per-tool error responses below; throw only when
  // neither plane has usable credentials.
  if (!gravityFormsClient || !wpClient) {
    await initializeClient();
  }

  // Route to appropriate handler
  // The client already validates internally, just pass params directly
  switch (name) {
    // Forms Management
    case 'gf_list_forms':
      return wrapHandler(() => gravityFormsClient.listForms(input), params)();
    case 'gf_get_form':
      return wrapHandler(() => gravityFormsClient.getForm(input), params)();
    case 'gf_create_form':
      return wrapHandler(() => gravityFormsClient.createForm(input), params)();
    case 'gf_update_form':
      return wrapHandler(() => gravityFormsClient.updateForm(input), params)();
    case 'gf_delete_form':
      return wrapHandler(() => gravityFormsClient.deleteForm(input), params)();
    case 'gf_validate_form':
      return wrapHandler(() => gravityFormsClient.validateForm(input), params)();

    // Entries Management
    case 'gf_list_entries':
      return wrapHandler(async () => {
        const result = await gravityFormsClient.listEntries(input);
        return params.compact !== false ? stripEntryMetaFromResponse(result) : result;
      }, params)();
    case 'gf_get_entry':
      return wrapHandler(async () => {
        const result = await gravityFormsClient.getEntry(input);
        return params.compact !== false ? stripEntryMetaFromResponse(result) : result;
      }, params)();
    case 'gf_create_entry':
      return wrapHandler(async () => {
        const result = await gravityFormsClient.createEntry(input);
        return params.compact !== false ? stripEntryMetaFromResponse(result) : result;
      }, params)();
    case 'gf_update_entry':
      return wrapHandler(async () => {
        const result = await gravityFormsClient.updateEntry(input);
        return params.compact !== false ? stripEntryMetaFromResponse(result) : result;
      }, params)();
    case 'gf_delete_entry':
      return wrapHandler(() => gravityFormsClient.deleteEntry(input), params)();

    // Form Submissions
    case 'gf_submit_form_data':
      return wrapHandler(() => gravityFormsClient.submitFormData(input), params)();
    case 'gf_validate_submission':
      return wrapHandler(() => gravityFormsClient.validateSubmission(input), params)();

    // Notifications
    case 'gf_send_notifications':
      return wrapHandler(() => gravityFormsClient.sendNotifications(input), params)();

    // Add-on Feeds
    case 'gf_list_feeds':
      return wrapHandler(() => gravityFormsClient.listFeeds(input), params)();
    case 'gf_get_feed':
      return wrapHandler(() => gravityFormsClient.getFeed(input), params)();
    case 'gf_create_feed':
      return wrapHandler(() => gravityFormsClient.createFeed(input), params)();
    case 'gf_update_feed':
      return wrapHandler(() => gravityFormsClient.updateFeed(input), params)();
    case 'gf_patch_feed':
      return wrapHandler(() => gravityFormsClient.patchFeed(input), params)();
    case 'gf_delete_feed':
      return wrapHandler(() => gravityFormsClient.deleteFeed(input), params)();

    // Utilities
    case 'gf_get_field_filters':
      return wrapHandler(() => gravityFormsClient.getFieldFilters(input), params)();
    case 'gf_get_results':
      return wrapHandler(() => gravityFormsClient.getResults(input), params)();

    // Field Operations - Intelligent field management
    case 'gf_add_field':
      return wrapHandler(async () => {
        if (!fieldOperations) {
          throw new Error('Field operations not initialized');
        }
        return await fieldOperationHandlers.gf_add_field(input, fieldOperations);
      }, params)();
    case 'gf_update_field':
      return wrapHandler(async () => {
        if (!fieldOperations) {
          throw new Error('Field operations not initialized');
        }
        return await fieldOperationHandlers.gf_update_field(input, fieldOperations);
      }, params)();
    case 'gf_delete_field':
      return wrapHandler(async () => {
        if (!fieldOperations) {
          throw new Error('Field operations not initialized');
        }
        return await fieldOperationHandlers.gf_delete_field(input, fieldOperations);
      }, params)();
    case 'gf_list_field_types':
      return wrapHandler(async () => {
        if (!fieldOperations) {
          throw new Error('Field operations not initialized');
        }
        return await fieldOperationHandlers.gf_list_field_types(input, fieldOperations);
      }, params)();

    // GravityView Inspector — every gv_* tool routes through the
    // abilities-derived handler map. Single dispatch keeps the switch
    // readable; the map is rebuilt whenever the abilities catalog is
    // (re)fetched.
    default:
      if (name === 'gk_reload_abilities') {
        if (!wpClient) {
          return createErrorResponse(
            'WordPress client not initialized. Set GRAVITYKIT_WP_URL + GRAVITYKIT_WP_USERNAME + GRAVITYKIT_WP_APP_PASSWORD in .env (or reuse the GRAVITY_FORMS_* credentials).'
          );
        }
        const before = abilityToolDefinitions?.length ?? 0;
        await ensureAbilitiesLoaded({ force: true });
        const after = abilityToolDefinitions?.length ?? 0;
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              loaded: !!abilityToolDefinitions,
              ability_tool_count: after,
              previous_count: before,
              catalog_source: abilityDiagnostics.source,
              site_url: wpClient.baseUrl,
              credential_source: wpClient.credentialSource,
              // The other plane's target beside this one's: a session that reads
              // one site and writes another looks identical to a working one from
              // inside a single tool response.
              gravity_forms_site: wpClient.gravityFormsBaseUrl,
              ...(wpClient.hostMismatch ? { host_mismatch: wpClient.hostMismatch } : {}),
              // Every ability the catalog carried that did not become a tool,
              // and why. Answers "it is registered but I cannot see it" without
              // reading the server's stderr.
              skipped: abilityDiagnostics.skipped,
              note: abilitiesStatusNote(abilityToolDefinitions),
            }, null, 2),
          }],
        };
      }
      // Any other name is a dynamic GravityKit ability tool (any product
      // prefix — gv_, gc_, …) or genuinely unknown. Self-heal the catalog
      // when the WP plane is up, then route by handler-map membership so
      // every product's tools dispatch, not just GravityView's.
      if (wpClient) {
        await ensureAbilitiesLoaded();
      }
      switch (classifyAbilityCall({ name, hasWpClient: !!wpClient, handlers: abilityToolHandlers })) {
        case 'dispatch':
          return wrapViewHandler(() => callAbility(name, input, extra.signal), params)();
        case 'no-wp-client':
          return createErrorResponse(
            'WordPress client not initialized. Set GRAVITYKIT_WP_URL + GRAVITYKIT_WP_USERNAME + GRAVITYKIT_WP_APP_PASSWORD in .env (or reuse GRAVITY_FORMS_BASE_URL / GRAVITY_FORMS_CONSUMER_KEY / GRAVITY_FORMS_CONSUMER_SECRET when the same WP install hosts both surfaces).'
          );
        case 'catalog-unreachable':
          return createErrorResponse(
            'GravityKit abilities catalog unreachable — no product tools are available. Fix WP connectivity / credentials, then call gk_reload_abilities to refresh.'
          );
        default:
          return createErrorResponse(`Unknown tool: ${name}`);
      }
  }
});

// =================================
// SERVER INITIALIZATION
// =================================

async function main() {
  try {
    // Create stdio transport — client initialization is deferred to first tool call
    // so the MCP handshake completes instantly (live site validation can take 3+ seconds)
    const transport = new StdioServerTransport();

    // Connect server to transport
    await server.connect(transport);

    logger.info('🚀 GravityKit MCP running on stdio');
  } catch (error) {
    logger.error(`Failed to start server: ${error}`);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  logger.info('👋 Shutting down GravityKit MCP...');
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('👋 Shutting down GravityKit MCP...');
  process.exit(0);
});

// Start the server
main().catch((error) => {
  logger.error(`Fatal error: ${error}`);
  process.exit(1);
});