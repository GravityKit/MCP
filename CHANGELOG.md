# Changelog

All notable changes to GravityKit MCP (formerly GravityMCP) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.8.0] - 2026-12-17

This release lets you approve or refuse changes to which entries a GravityView View shows, before an AI assistant saves them.

### ✨ Added

- **GravityKit MCP asks you before an AI assistant changes which entries a View shows.** Turning off "Show only approved entries", or changing a saved View's filters, now opens a yes/no prompt that the assistant can't answer for you. It needs an AI app that supports MCP prompts (elicitation) and the GravityView release after 3.15.2; in other apps the assistant has to ask you in the chat.

## [2.7.0] - 2026-12-15

This release helps AI agents add Live Filters and build a GravityView View in fewer calls.

### ✨ Improved

- **The server instructions describe building a GravityView View in fewer calls.** On GravityView versions that support it, `gv_views_list` with a `form_id` returns what a build needs, and `gv_view_create` adds the search bar and Live Filters in the same call. The instructions also point fields with choices to Live Filters on sites with GravityView Pro (and to the search bar on sites without it).

## [2.6.3] - 2026-12-11

This release brings back GravityCharts' chart tools in AI clients that check tool schemas, and fixes tools that failed on sites before WordPress 7.2.

### 🐛 Fixed

- **`gcharts_chart_create`, `gcharts_chart_patch` and `gcharts_chart_validate` show up again.** AI clients that check tool schemas against JSON Schema 2020-12, Claude among them, left out the three tools because of how a chart's goal limit was written ("exclusiveMinimum must be number"). Tool schemas now list only the limits WordPress checks, in the 2020-12 form, using the same rule as GravityKit Foundation's catalog.
- **Tools no longer fail when a result holds an empty object on sites before WordPress 7.2.** WordPress sent the empty object as `[]`, which did not match the tool's output schema. Those results now come back as `{}`.

### ✨ Added

- **Codex CLI setup steps in the README**, and why ChatGPT can't connect to this server.

### 🔒 Security

- **Library dependencies were updated based on security advisories:** `cross-spawn` to 7.1.2.

## [2.6.2] - 2026-11-08

This release updates library dependencies based on security advisories.

### 🔒 Security

- **Library dependencies were updated based on security advisories:** the MCP SDK to 1.32.2, `axios` to 1.21.0, `follow-redirects` to 1.16.3, `zod` to 4.6.7, `body-parser` to 2.4.0, `qs` to 6.17.1, `express-rate-limit` to 8.7.3, `fast-uri` to 4.2.3 and `ip-address` to 10.7.6.

## [2.6.1] - 2026-10-14

### 🔒 Security

- **Library dependencies were updated based on security advisories:** the MCP SDK to 1.32.1, `proxy-addr` to 2.0.8, `hono` to 4.13.13, `@hono/node-server` to 2.1.5, `qs` to 6.16.0, `path-to-regexp` to 8.4.2 and `body-parser` to 2.3.0.

### 🐛 Fixed

- **`gf_update_field` refuses a field property sent outside `properties`.** A property sent beside `properties` instead of inside it, such as `placeholder: "Your name"`, was dropped and the call still reported success. The reply now names the property and shows it nested under `properties`.
- **`gf_update_field` refuses a call with nothing to change.** A call with no `properties`, or an empty one, changed nothing. It is now refused.
- **`gf_update_field` refuses a change to a field's ID.** Field IDs cannot change, so a `properties.id` that differs from `field_id` is now refused instead of being ignored. Sending a field back with its own ID still works.

## [2.6.0] - 2026-10-01

This release improves how Gravity Forms tools save the values they are sent: checkbox, multiselect, name and address values have improved structures. Requests that cannot save a value say so instead of reporting success. Feed and form updates keep the settings that weren't touched, and field edits made at the same time no longer overwrite each other. Card numbers, security codes and passwords are kept out of entries. Two library dependencies were updated based on security advisories.

### 🔒 Security

- **The GravityKit product tools now use the same site as the Gravity Forms tools.** Each set of tools worked out its own address and credentials, and the product tools preferred a local-development address if your shell had one set. A server configured with only `GRAVITY_FORMS_*` could send `gv_*` reads and writes, and the credentials with them, to a different site than the one you meant. Both now follow the Gravity Forms site unless `GRAVITYKIT_WP_URL` says otherwise, and if you do point them at different hosts, the server names both at startup and in `gk_reload_abilities`.
- **Card numbers, security codes and passwords stay out of entries.** Gravity Forms masks a card number and drops a password when someone submits a form, but the entries API keeps whatever it is handed. `gf_create_entry` and `gf_update_entry` now turn down a full card number, a security code, an expiration date, a cardholder name, and a password, and tell you what to send instead: an already-masked number such as `XXXXXXXXXXXX1234`, or `gf_submit_form_data`, which goes through the form and masks it for you.

### ✨ Improved

- **More field values are saved when sent improperly.** A few field types store their answers in more than one place, so a value sent as one lump used to be accepted and then saved nowhere. These now save, or the reply tells you how to send them:
  - **Checkboxes.** Improved handling of updating multiple checkboxes at once.
  - **Multiselects.** A choice containing a comma, such as `Reno, NV`, stays one choice instead of splitting into `Reno` and `NV`.
  - **Names and addresses.** Whole Name or Address fields sent as one value are rejected and the reply lists the parts to use.
  - **Radio buttons and dropdowns.** Multiple values are rejected, since they only accept one answer.
  - **A wrong field number.** Name a field the form does not have and the reply lists the form's real field IDs.
- **Dates round-trip.** `date_created` accepts the format Gravity Forms returns, so an entry's own value can be sent straight back, as well as ISO 8601 with a time zone.
- `gf_update_entry` now updates `date_updated`, so an edited entry no longer looks untouched since it was created.

### 🐛 Fixed

- **Listing entries keeps to the form you name.** `gf_list_entries` with `form_id` searched every form on the site, so the entries and the count could come from another form.
- **Updating a feed or form keeps the settings you did not send.** Sending one setting used to wipe the rest. The call now lists what would be lost and changes nothing. Send the whole set, or pass `replace` to clear it on purpose. A confirmation or notification sent without an `id` is given one, instead of overwriting another.
- **Field edits are safe to run side by side.** Several field calls on one form used to overwrite each other. Only the last one took effect, and all of them reported success. They now take turns, and `gf_add_field` reports the field as it was saved.
- **Notifications created with these tools now fire.** Gravity Forms needs an event set on a notification. Its form editor adds one; these tools did not. `gf_send_notifications` now reports which notifications went out, and says why if none did, instead of always answering `sent: true`. It checks the `form_id` you pass against the entry, and turns down `to`, `from` and `reply_to`, which it cannot apply.
- **`gf_delete_field` with `cascade: true` now deletes the field.** It says which conditional logic it cleaned up, and which calculations or merge tags still point at the field. Deleting a field that logic depends on asks for `force` first.
- **A missing form is now an error.** `gf_get_results` used to report success with the error hidden inside.
- **`gf_list_feeds` honors `form_id` and `include`.** It also says it lists active feeds only. To find a feed created with `is_active: false`, use `gf_get_feed`.
- **Submissions keep what you send.** An address or a list used to arrive as one run-together string. A submission with nothing in it reported success. Both ways of writing a multi-part field name now work, `input_6.3` and `input_6_3`. Sending both with different values is turned down. `field_values` is no longer accepted, since Gravity Forms ignores it here. Send each value as `input_1`, `input_2` and so on.
- **Paging options Gravity Forms ignores are turned down.** `gf_list_entries` wants them inside `paging`. `gf_list_forms` reads only `include`.

### 📦 Updated

- `axios` to 1.20.0 and `fast-uri` to 4.2.1, both past known advisories.

## [2.5.0] - 2026-09-17

This release improves how GravityKit product tools register themselves: they now publish output schemas and return more structured results. Destructive requests can be permitted per-product instead of all or nothing, and a site with more than 50 abilities now exposes all of them. GravityKit MCP also installs into Claude Desktop [as a one-click extension](https://github.com/GravityKit/MCP/releases/latest/download/gravitykit-mcp.mcpb). Gravity Forms tools gain more accurate errors and improved feed and field handling.

### 🚀 Added
- **A Claude Desktop extension.** GravityKit MCP now builds as a [one-click `.mcpb` bundle](https://github.com/GravityKit/MCP/releases/latest/download/gravitykit-mcp.mcpb), so connecting Claude Desktop to a site is installing a file and filling in four fields — site address, WordPress username, application password, and what the assistant is allowed to delete — rather than hand-editing a JSON config..
- **Product tools now publish an output schema, a title, and structured results.** Generated tools described only their input. Each now declares its result shape and a human-readable title, and returns `structuredContent` alongside the text, which clients that support it can read directly.
- **An ability that does not become a tool now says why.** Tools missing from the list were indistinguishable from a product that was not installed. The server now reports each one it skipped and the reason, in the response rather than only in a log.
- **Transient failures are retried.** A site answering 429, 502, 503 or 504 is busy, not refusing, and the documentation had long promised a retry that was never implemented. Those four statuses are now retried with a backoff; 401 and 403 are answers and are never retried.
- **The tool catalog refreshes itself when it goes out of date.** Upgrading a product mid-session left an assistant holding tools the site no longer had, and every call failed until it reconnected. The server now notices a call that names a missing ability, refetches the catalog, and tells the client the tool list changed.

### ✨ Improved
- **Sites with more than 50 abilities now expose all of them.** The fallback catalog read took only the first page, so a large site silently lost every tool past the first fifty. It now reads every page.
- **Ability results are no longer stripped of empty values.** Compacting a response removed keys whose value was null, empty or `false` which, on a status report, made "not running" indistinguishable from a field that does not exist. Product tools now return what the site sent.

### 🔒 Security
- **Forced `fast-uri` to 4.1.3.** It arrives through the schema validator the server uses on every tool call. Contributed by @anupamme (#15).
- **Updated the Model Context Protocol SDK to 1.30.0 and `form-data` to 4.0.6.** The `form-data` bump closes a published advisory reachable through the HTTP client. The SDK move carries no protocol change — the server still speaks 2025-11-25.
- **Updated axios, the library the server uses to talk to your site, to 1.18.0.** Contributed by @anupamme (#14).

### 🐛 Fixed
- **`gf_delete_field` now respects the delete switch.** Deleting a form, entry, or feed required `GRAVITY_FORMS_ALLOW_DELETE=true`, but deleting a field did not, so a server set to refuse deletions still let an assistant remove a field, and a removed field does not go to the Trash. Field deletion is now refused the same way, and the tool's description says so. Contributed by @mechkw (#13).
- **A product tool that states no safety annotations is no longer reported as safe.** The MCP specification treats an unstated `destructiveHint` as destructive, but an ability that declared neither `destructive` nor `readonly` was published to clients as harmless. Unstated now means destructive, so a product that forgets to annotate an ability errs toward warning the assistant rather than reassuring it. Spotted by @mechkw (#13).
- **`gf_list_forms` no longer advertises search and pagination it does not have.** The description promised both; the schema offered neither, and Gravity Forms' `/forms` endpoint implements neither — it declares `search`, `page` and `per_page` and then ignores all three, returning every active form at once. An agent told the tool could search would read an unfiltered list as a filtered one. The description now says what the tool does: active forms by title, `include` to fetch specific ids whatever their state, and no search or paging. The `compact` option's description was also inverted — it said the default returned raw data when the default strips empty values.
- **`gf_update_field` no longer blocks harmless updates, and now guards the changes that matter.** Any update to a field referenced by conditional logic demanded `force`, even a label change that cannot affect a rule, which taught agents to pass `force` on every call. Meanwhile a change to a field a calculation formula depends on went through with no warning at all. The gate now fires only when the update changes properties dependents consume (`type`, `choices`, `inputs`) on a field with dependent conditional logic, calculations, or merge tags (the same dependency set `gf_delete_field` checks). Cosmetic updates always proceed, with dependency information still reported in warnings.
- **Compact responses now strip empty values everywhere, including repeated objects.** When the same object appeared twice in a response (for example, `gf_update_field` returns the updated field both as `field` and as `changes.after`), the second occurrence came back raw with all its empty values, inflating token usage and making the two copies look different. The cycle guard now tracks only the current recursion path, so shared objects are compacted at every occurrence while real cycles still terminate safely.
- **`gf_get_results` now supports search criteria.** The client forwarded search parameters, but validation stripped them, so every call returned unfiltered results with no warning. The tool now accepts the same `search` object as `gf_list_entries` (field filters, mode, date range) and passes it to Gravity Forms, which honors it when aggregating quiz, poll, and survey results.
- **Requests now send the correct User-Agent.** The auth layer hardcoded a stale `Gravity MCP v1.0.0` User-Agent that silently overrode the versioned one on every Gravity Forms request, defeating server-side diagnostics. Auth headers now carry only `Authorization`, and a test captures the header an actual HTTP server receives so the regression cannot hide behind client defaults again.
- **The MCP handshake now reports the real server version.** It was hardcoded to 2.1.0, so clients logged the wrong version for every release since. The handshake now reads the single-sourced version from package.json, and a test fails if it ever drifts again.
- **The `compact` response option no longer leaks into data saved to WordPress.** `compact` and `test_mode` are server-side options, but they rode along in the request body for entry, form, feed, and submission writes. On `gf_update_form` that polluted the saved form configuration with a stray `compact` key (verified against a live site; entries were unaffected because Gravity Forms discards unknown entry keys on write). Control options are now removed before any request reaches the site.
- **`gf_create_feed` now honors `is_active: false`.** The tool advertised `is_active`, but validation dropped it and Gravity Forms ignores it on create, so every feed was created active. The client now creates the feed and immediately deactivates it when `is_active: false` is requested, returning the feed in its final state.
- **Gravity Forms tool errors now include the details WordPress returned.** When the API rejected a request, every `gf_*` tool reported only a one-line message and dropped the HTTP status, error code, and per-parameter details, leaving the agent without the information it needed to correct the call. Those details now pass through to the error response, matching what the GravityKit product tools already did.
- **GravityKit product tools (`gv_*`) now carry safety annotations, and destructive ones are gated per product.** Generated tools shipped without MCP annotations, so a client had no signal that `gv_view_delete` destroys data and no way to tell a read from a write. Each tool now advertises whether it is read-only, destructive or idempotent, and destructive tools stay disabled until they are named in `GRAVITYKIT_MCP_ALLOW_DESTRUCTIVE` — by exact tool name, by product prefix (`gmig`, `gv`), or `all`. A disabled tool now says so in its own description, and names what to switch on, instead of failing only when called.
- **`gf_add_field` now places fields at the top of a form when asked.** Requesting `prepend`, `index: 0`, or `before` the first field silently added the field to the end of the form while reporting a different position. Index 0 is now honored everywhere a position is calculated.
- **`gf_add_field` can no longer create duplicate field ids.** Passing `properties.id` overrode the safely generated id with no collision check, so a duplicate id could corrupt the form and every entry saved after it. Supplied ids now follow the same rules as `gf_create_form`: a fresh valid id is kept; a duplicate, non-numeric, or out-of-range id is replaced with a generated one and the response says so. `properties.type` can no longer override the declared field type either.
- **`gf_update_feed` no longer wipes a feed's settings on a partial update.** Updating one property (for example toggling `is_active`) sent the feed back to WordPress without its `meta`, erasing the feed's entire configuration. Validation now leaves out fields the caller did not send, so the existing settings are preserved. The same fix keeps `gf_patch_feed` from sending phantom empty fields.
- **Guidance for side-by-side (horizontal) search bars.** Asked to arrange a View's search fields in one horizontal row, agents set the search bar's `search_layout` setting, which persists but changes nothing, leaving the fields stacked. The server instructions now document the mechanism GravityView actually renders: add an `area_settings` entry with `layout: "row"` into the search bar's `search_fields_section` position bucket (read it with `gv_view_config_get`, write it back with `gv_view_widget_patch`). A new `search.horizontal-layout` release-gate task guards this end to end on a small model.

## [2.4.1] - 2026-06-25

This release lets the field tools work with custom and third-party field types (not just the ones built into Gravity Forms), and tightens input handling and security across the server.

### 🐛 Fixed
- **`gf_add_field` now accepts custom and third-party field types.** Field types added by other plugins were previously rejected because they aren't in the built-in registry. They are now created normally, with a note when type-specific defaults or sub-inputs aren't available; pass `inputs`/`choices` explicitly for custom compound or choice fields.
- **Compound field sub-inputs stay consistent with the field's id.** When a field's id is auto-assigned or differs from the one supplied, its sub-input ids (e.g. `5.1`, `5.2`) are rebased to match, so `name`, `address`, and custom compound fields save to the right inputs.
- **`gf_update_field` no longer saves a change it then reports as blocked.** When a field had dependent conditional logic and `force` wasn't set, the update was written before the "use force to proceed" response, so the check protected nothing. The dependency check now runs before the write (matching `gf_delete_field`).
- **Hardened tool-input handling.** Malformed or hostile input to the field, validation, and dependency helpers (empty/`null`/non-string field types, `null` properties or position, a `null` entry in a form's `fields`, non-scalar filter values, self-referential objects) now returns a clean error or is handled safely instead of failing opaquely.
- **Security and validation hardening.** Loopback detection no longer treats a remote `127.x` domain as local (which could have allowed Basic auth over plain HTTP); `Cookie` headers and values are masked in logs; confirmation-redirect URL validation accepts dotless hosts (localhost/intranet); and duplicate or out-of-range explicit field ids are corrected so generated forms stay valid (an out-of-range id can no longer stall form creation).

## [2.4.0] - 2026-06-19

This update adds additional guards to make sure Gravity Forms entries save correctly for every field type, so an AI assistant gets the entry format right the first time. Adds explicit support for the `password` field type and Gravity Wiz Nested Forms, plus a benchmark suite that ensures the MCP works well with small models.

### 🚀 Added
- **`password` field type** in the registry.
- **Expanded `entry_input` hints in `gf_list_field_types` summary mode** for every field type whose entry format isn't an obvious plain string.
- **Nested Form (`form`) field config in the registry + `gf_list_field_types --detail`**: documents the GP Nested Forms `gpnfForm` (child form id) and `gpnfFields` ("Summary Fields", which child fields show in the nested summary).

### ✨ Improved
- **`gf_create_form` auto-assigns field ids when omitted**, preventing an AI round-trip with smaller models.
- **`gf_delete_form` / `gf_delete_entry` descriptions** now state the safe Trash default explicitly and instruct the model to proceed with Trash unless the user asks to permanently delete
- **Server `instructions`** now point to GravityView's search-bar flow.
- **Fixes GravityKit tool fetching with one-shot clients.** Clients that read the ability catalog once (e.g. `claude -p`) now wait to receive the GravityKit ability list.

### 🐛 Fixed
- **No-input GravityView tools (e.g. `gv_forms_list`) failed with "input is not of type object".** Readonly abilities called with no arguments sent the `/run` request with no `input` parameter, which the WordPress Abilities API rejected as a non-object (400). The loader now always sends an object-shaped input (`input=` on GET/DELETE, which WordPress reads as an empty object; `{input:{}}` on POST), so tools that take no arguments work.
- **Improved support for complex field types**, including `address`, `chainedselect`, `survey_rank`, `date`, and the survey/quiz/poll fields.
- **Corrected storage structures** for many field types, helping improve first-time success rates.
- **`sorting.is_numeric` is interpreted strictly.** Sorting is now valid only when it genuinely means true (`true`, `1`, `"true"`, `"1"`) and omitted otherwise so GF falls back to lexical ordering.
- **Improved cleanup** Any crashed or improperly-killed client left an orphaned process running.

### 💻 Developer Notes
- Adds dev-only benchmark suites (not shipped in the npm package):
  - `npm run bench`: the AI release gate that drives the full MCP surface through a small model (`claude-haiku-4-5`) and grades real Gravity Forms/GravityView state.
  - `npm run bench:field-output`: a deterministic field-output smoke suite.
  - `npm run bench:field-storage`: field-storage validation against real add-ons.
  - `npm run bench:nested-forms`: a front-end render test confirming a parent View shows a nested form's Summary Fields (directory shows child ids; single entry renders the child table).

## [2.3.0] - 2026-06-16

A second correctness pass on the `gf_*` plane — three tools that failed on valid input — plus clearer server instructions. Verified against live Gravity Forms.

### 🐛 Fixed
- **`gf_add_field` and `gf_update_field` crashed on every call** with `getWarnings is not a function`. `FieldManager` called a validator method that did not exist, so both tools threw before reaching the API. `FieldAwareValidator.getWarnings()` now exists (returns warnings for a missing label or a choice field with no choices; never throws) and both tools work.
- **`gf_validate_form` created a real entry instead of validating.** Like the 2.2.0 `gf_validate_submission` fix, it POSTed to `/submissions`; it now uses the dedicated `/forms/{id}/submissions/validation` route and returns `{valid, validation_messages, page_number}` **without persisting an entry**.
- **`field_values` was typed as an object** on `gf_submit_form_data` and `gf_validate_form` — the inverse of Gravity Forms, which declares it as a string/array of dynamic-population data and rejects an object with a 400. It now accepts a query string or array; objects are rejected client-side with a message pointing to the `input_N` keys for submitted values.
- **`sorting.is_numeric: false` forced numeric ordering.** GF never casts the flag, so the string `"false"` read as truthy. `is_numeric` is now sent only when truthy and omitted otherwise.

### ✨ Improved
- Server `instructions` rewritten from a second-person playbook into declarative two-plane prose. The imperative phrasing was echoed back by some non-Claude-Code clients as injected commands; the tools are self-describing, so the instructions now just state the `gf_*` / `gv_*` planes and point at the `gv_*_list` discovery tools and `gk_reload_abilities`.

## [2.2.0] - 2026-06-16

A correctness pass on the Gravity Forms (`gf_*`) plane, verified against Gravity Forms 2.10.3 source and a live GF site (self-seeding `npm run test:live` harness).

### 🐛 Fixed
- **`gf_list_entries` pagination, sorting, and exclude were silently ignored.** `paging`/`sorting` were JSON-encoded, but GF reads them as bracketed array query params, so it fell back to the first 10 entries (page 1) and `id`/`DESC`. They are now serialized to GF's actual wire contract — pagination, sorting, and multi-form (`form_ids`) queries work. (#4)
- **`gf_validate_submission` performed a real submission and threw on invalid input.** It POSTed to `/submissions` with an ignored `validation_only` flag and the HTTP client threw on GF's normal `400 {is_valid:false}` response. It now uses the dedicated `/forms/{id}/submissions/validation` route and returns `{valid, validation_messages, page_number}` **without creating an entry**.
- **`gf_submit_form_data`** returns `{success:false, validation_messages}` on a rejected submission instead of discarding the messages.
- **`gf_send_notifications` never sent.** It posted a `notification_ids` body array, but GF reads `_notifications` (comma-separated) and `_event` as query params and returns a bare array. Request/response shapes corrected; null/empty IDs are rejected rather than silently triggering "send all".
- **`gf_list_forms` `total_count` was always 0** (it read an `X-WP-Total` header GF doesn't send for `/forms`); it now reflects the number of forms returned.
- **`search.mode` (any/all) was ignored** — it was placed at the search-object top level, but GF reads it inside `field_filters`; OR/AND now apply.
- **`field_filters` `IN`/`NOT IN`/`NOTIN` with array values were flattened to a scalar** (broke membership matching; `NOTIN` caused a PHP fatal 500). Array values are preserved.
- **ID validation silently coerced bad input** — hex strings (`"0x10"`→16), booleans (`true`→1), scientific notation, and integers beyond `MAX_SAFE_INTEGER` produced wrong-but-valid IDs. These are now rejected.
- **`gf_list_entries` response normalization** always returns an entries array and a numeric `total_count` (no more `null`/empty-string/fabricated entries on unexpected bodies).
- Field-filter operator validation is case-insensitive (matches GF); `value: null` is rejected instead of matching the literal text `"null"`; `entry_id: 0` reports "must be a positive integer".

### 🚀 Added
- **`gf_list_entries`** now supports and advertises GF's native `include` (fetch-by-ID, returns entries of **any** status), `paging.offset`, `sorting.is_numeric`, and querying multiple forms at once.
- Self-seeding live end-to-end test harness (`npm run test:live`) that provisions its own throwaway forms/entries against a real Gravity Forms site and tears them down.
- Adversarial `*-hardening` test suites (client, validation, sanitize, schema) covering hostile and edge-case input.

### ✨ Improved
- `include` uses GF's native fast-path (any status); `exclude` maps to an `id NOT IN` search filter. `gf_list_forms` no longer accepts the `status`/`active`/`exclude` params that GF's `/forms` endpoint ignores.

### 🔒 Security
- `sanitize()` now masks common secret field names (`secret`, `client_secret`, `private_key`, `*_secret_key`, `password`); `sanitizeUrl()` masks `oauth_signature` and HTTP Basic `user:pass@` credentials in logged URLs.

## [2.1.0] - 2026-03-31

### 🐛 Fixed
- Checkbox field values created via MCP now use proper Gravity Forms dot-notation sub-inputs instead of JSON array strings. Values are matched against choices by value then text, with HTML entity decoding for ampersands. Closes #1
- Multiselect arrays normalized to comma-separated strings (REST API v2 format)
- Radio/select arrays take first element; list/chainedselect arrays pass through unchanged
- Hidden inputs (e.g., Select All) skipped during checkbox expansion
- Update entry correctly clears stale checkbox sub-inputs via fetch-then-merge
- Field registry: corrected storage definitions for checkbox (compound/dotNotation, not array/json), multiselect (commaSeparated, not json), consent (3 sub-inputs, not 2), chainedselect (compound, not single)
- Field registry: added variant-specific storage for product, option, post_category, post_custom_field, quiz, poll
- Field registry: added base `survey` type with all 8 inputType variants; moved hasChoices to variant level so text/textarea variants don't require choices
- Field validation: fixed compound/array ordering so checkbox hits array branch (not compound) in getFieldValue, processSubmissionData, extractSubmissionValue
- Validation: removed unused imports, fixed validator name references, added JSON string→array parsing for MCP clients that serialize arrays as strings

### 🚀 Added
- `_normalizeArrayValues()` in GravityFormsClient: fetches form schema to match array values to correct sub-input IDs for all choice-based field types
- 41 array normalization tests covering checkbox, multiselect, radio, select, option, quiz, poll, survey, post_category, post_custom_field, list, entry_tags, HTML entity decoding, and mixed-form scenarios
- 25 field registry tests verifying storage definitions and variant-specific overrides
- Compound field fallback: logs warning and stores as single value when subInput mapping is missing

## [2.0.0] - 2026-03-31

### ✨ Improved
- **Renamed project from GravityMCP to GravityKit MCP**
- npm package: `@gravitykit/gravitymcp` → `@gravitykit/mcp`
- GitHub repo: `GravityKit/GravityMCP` → `GravityKit/MCP`
- MCP server name: `gravitymcp` → `gravitykit-mcp`
- CLI binary: `gravitymcp` → `gkmcp`
- Environment variable: `GRAVITYKIT_MCP_TEST_MODE` (legacy `GRAVITYMCP_TEST_MODE` still supported)
- User-Agent header updated to `GravityKit MCP/2.0.0`

### 🔄 Backwards Compatibility
- The old `@gravitykit/gravitymcp` npm package is published as a bridge that depends on `@gravitykit/mcp` with a deprecation notice — existing installs continue working
- GitHub auto-redirects old repo URL (`GravityKit/GravityMCP`) to the new one
- `GRAVITYMCP_TEST_MODE` environment variable still works alongside new `GRAVITYKIT_MCP_TEST_MODE`

## [1.4.1] - 2026-03-20

### 🐛 Fixed
- Race condition in concurrent fetch-then-merge updates: added per-resource mutex to serialize mutations on the same form/entry/feed
- `FieldManager` double-fetch eliminated: new `replaceForm()` does direct PUT without re-fetching (3 HTTP calls → 2 per field op)
- `console.log` calls in 7 files replaced with `logger.info`/`logger.warn` to prevent JSON-RPC stdout corruption
- `mcp.json` phantom `gf_submit_form` tool removed, 4 field operation tools added, version synced
- `_variant`/`_meta` internal metadata stripped from field objects before sending to API
- Field operation errors now propagate to `wrapHandler` with `isError: true` instead of being silently swallowed
- Name field sub-input IDs corrected (`.2`=prefix, `.3`=first, matching Gravity Forms)
- Feature filter `conditional` now maps to correct registry key `supportsConditionalLogic`
- `gf_delete_feed` description now mentions `ALLOW_DELETE` requirement

### 🚀 Added
- `ResourceMutex` utility (`utils/mutex.js`) with `acquire`/`release` and `withLock()` for safe concurrent operations
- `replaceForm(formId, formData)` client method for direct PUT without re-fetch
- MCP tool annotations on all 26 tools (`readOnlyHint`, `destructiveHint`, `openWorldHint`)
- Server-level `instructions` string documenting compact mode (sent once at session start)
- 31 new tests: 22 bug regression tests + 9 mutex concurrency tests

### ✨ Improved
- Tool descriptions stripped of repeated compact boilerplate (~130 tokens saved per `tools/list` call)
- `compact` property description shortened to "Return raw uncompacted data"

### 🗑️ Removed
- Redundant `gf_list_form_feeds` tool (`gf_list_feeds` with `form_id` does the same thing plus addon filtering)
- Deprecated `crypto` and unused `form-data` npm dependencies
- False `batch_operations: true` claim from `mcp.json`

## [1.4.0] - 2026-03-20

### 🚀 Added
- Test mode environment resolution: when `GRAVITYMCP_TEST_MODE=true`, the client automatically uses `GRAVITY_FORMS_TEST_*` env vars (base URL, consumer key/secret) instead of live credentials
- `testConfig.resolveEnv()` method in `config/test-config.js` as the canonical place for environment resolution
- Init log now shows `(TEST MODE)` indicator when connecting to test site
- Support for `GRAVITY_FORMS_TEST_BASE_URL` env var (in addition to existing `GRAVITY_FORMS_TEST_URL`)

### 🐛 Fixed
- Removed 4 unused variable warnings (`response` in delete methods, `safeHeaders` in request interceptor)

## [1.3.0] - 2026-03-10

### 🚀 Added
- Compact mode: `stripEmpty()` recursively removes `null` and `""` values from all responses to reduce token usage
- Entry meta stripping: plugin-added meta keys (e.g., `gv_revision_*`, `helpscout_conversation_id`) are stripped by default via `stripEntryMeta()`
- Pass `compact=false` for full raw data

### 🐛 Fixed
- Updated axios and MCP SDK to patch security vulnerabilities

## [1.1.0] - 2026-03-10

### ✨ Improved
- Reduced token usage across all tool responses: no pretty-print, no redundant `message` strings, no echo-back of input IDs
- Updated AGENTS.md and CLAUDE.md for token optimization documentation

### 🐛 Fixed
- Granted `contents:write` permission in publish CI workflow

## [1.0.5] - 2026-02-18

### 🐛 Fixed
- Fixed OAuth signature generation in `validateRestApiAccess` to pass full URL, method, and params to `getAuthHeaders()`
- Fixed confirmations and notifications validation to accept objects keyed by ID instead of arrays, matching Gravity Forms' actual data format
- Added defensive optional chaining for `httpClient.defaults.baseURL`

### ✨ Improved
- Updated test helpers: added `defaults.baseURL` to MockHttpClient
- Updated test data and validation tests to use object format for confirmations and notifications

## [1.0.4] - 2025-01-13

### 🚀 Added
- Comprehensive data sanitization for secure logging
- GitHub Actions workflows for automated testing and publishing
- Self-signed SSL certificate support for local development
- Auto-generate inputs array for compound fields in `gf_create_form`
- Load `.env` from working directory with project fallback

### 🐛 Fixed
- Updated CodeQL Action to v3

### ✨ Improved
- Removed local Claude settings from version control

## [1.0.3] - 2024-12-09

### ✨ Improved
- Renamed package from `gravity-mcp` to `GravityMCP` for consistency
- Updated all documentation references to use new naming
- Improved Claude Desktop configuration example

### 🗑️ Removed
- Removed obsolete rename script

### 🚀 Added
- GitHub Actions workflow for automated npm publishing
- GitHub Actions workflow for continuous testing

## [1.0.2] - 2024-12-09

### 🐛 Fixed
- Fixed logging for MCP and test modes

## [1.0.1] - 2024-12-09

### 🚀 Added
- Initial release of GravityMCP
- Full Gravity Forms REST API v2 coverage
- 28 MCP tools for complete forms management
- OAuth 1.0a and Basic authentication support
- Advanced search and filtering capabilities
- File upload support
- Comprehensive test suite
- Dual environment configuration (test/production)

### 🚀 Features
- Forms management (6 tools)
- Entries management (6 tools)
- Field operations (4 tools)
- Form submissions (2 tools)
- Add-on feeds (7 tools)
- Notifications (1 tool)
- Field filters (1 tool)
- Results/Analytics (1 tool)

[2.8.0]: https://github.com/GravityKit/MCP/releases/tag/v2.8.0
[2.7.0]: https://github.com/GravityKit/MCP/releases/tag/v2.7.0
[2.6.3]: https://github.com/GravityKit/MCP/releases/tag/v2.6.3
[2.6.2]: https://github.com/GravityKit/MCP/releases/tag/v2.6.2
[2.6.1]: https://github.com/GravityKit/MCP/releases/tag/v2.6.1
[2.6.0]: https://github.com/GravityKit/MCP/releases/tag/v2.6.0
[2.5.0]: https://github.com/GravityKit/MCP/releases/tag/v2.5.0
[2.4.1]: https://github.com/GravityKit/MCP/releases/tag/v2.4.1
[2.4.0]: https://github.com/GravityKit/MCP/releases/tag/v2.4.0
[2.3.0]: https://github.com/GravityKit/MCP/releases/tag/v2.3.0
[2.2.0]: https://github.com/GravityKit/MCP/releases/tag/v2.2.0
[2.1.0]: https://github.com/GravityKit/MCP/releases/tag/v2.1.0
[2.0.0]: https://github.com/GravityKit/MCP/releases/tag/v2.0.0
[1.4.1]: https://github.com/GravityKit/MCP/releases/tag/v1.4.1
[1.4.0]: https://github.com/GravityKit/MCP/releases/tag/v1.4.0
[1.3.0]: https://github.com/GravityKit/MCP/releases/tag/v1.3.0
[1.1.0]: https://github.com/GravityKit/MCP/releases/tag/v1.1.0
[1.0.5]: https://github.com/GravityKit/MCP/releases/tag/v1.0.5
[1.0.4]: https://github.com/GravityKit/MCP/releases/tag/v1.0.4
[1.0.3]: https://github.com/GravityKit/MCP/releases/tag/v1.0.3
[1.0.2]: https://github.com/GravityKit/MCP/releases/tag/v1.0.2
[1.0.1]: https://github.com/GravityKit/MCP/releases/tag/v1.0.1
