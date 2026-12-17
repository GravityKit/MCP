/**
 * Changes a person has to approve: the server asks them through MCP elicitation, so the agent
 * cannot answer for them. The last tests run the real server against a fake WordPress site.
 */

import test from 'node:test';
import assert from 'node:assert';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { canAskPerson, hideApprovalInput, runWithApproval } from '../src/approval.js';

const APPROVAL = { code: 'gv_rest_approval_required', setting: 'show_only_approved', question: 'Show visitors entries that nobody approved in the View "Roster"?' };
const FILTER = { code: 'gv_rest_approval_required', setting: 'search_value', question: 'Change "Search Value" from "Ann" to "Bob" in the View "Roster"?' };

const refusal = (...errors) => Object.assign(new Error('Request failed with status code 409'), {
  response: { status: 409, data: { code: errors[0].code, message: 'refused', data: { status: 409, errors } } },
});

/** A site that refuses until `person_approved` names every setting in `errors`. */
function site(...errors) {
  const calls = [];
  const call = async (input) => {
    calls.push(input);
    const approved = input.person_approved ?? [];
    const open = errors.filter((e) => !approved.includes(e.setting));
    if (open.length) throw refusal(...open);
    return { ok: true };
  };
  return { calls, call };
}

const answer = (action) => {
  const asked = [];
  return { asked, ask: async (message) => { asked.push(message); return { action }; } };
};

test('the person saying yes sends the change again with their approval', async () => {
  const { calls, call } = site(APPROVAL, FILTER);
  const { asked, ask } = answer('accept');

  const result = await runWithApproval({ input: { id: 5 }, call, ask });

  assert.deepEqual(result, { ok: true });
  assert.equal(asked.length, 1, 'one prompt covers every change in the call');
  assert.match(asked[0], /nobody approved in the View "Roster"/);
  assert.match(asked[0], /from "Ann" to "Bob"/);
  assert.deepEqual(calls, [{ id: 5 }, { id: 5, person_approved: ['show_only_approved', 'search_value'] }]);
});

test('an approval the agent sends is ignored: the person is still asked', async () => {
  const { calls, call } = site(APPROVAL);
  const { asked, ask } = answer('decline');

  await assert.rejects(
    runWithApproval({ input: { id: 5, person_approved: ['show_only_approved'] }, call, ask }),
    /said no.*Nothing was saved/s,
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(calls, [{ id: 5 }]);
});

test('closing the prompt or failing to show it saves nothing', async () => {
  for (const ask of [async () => ({ action: 'cancel' }), async () => { throw new Error('Request timed out'); }]) {
    const { calls, call } = site(APPROVAL);
    await assert.rejects(runWithApproval({ input: { id: 5 }, call, ask }), /got no answer.*Nothing was saved/s);
    assert.equal(calls.length, 1);
  }
});

test('a call with other mistakes goes back to the agent before the person is asked', async () => {
  const mistake = { code: 'gv_rest_invalid_template_setting', message: 'page_size must be a number.', setting: 'page_size' };
  const { asked, ask } = answer('accept');
  const error = refusal(APPROVAL, mistake);

  await assert.rejects(runWithApproval({ input: {}, call: async () => { throw error; }, ask }), (thrown) => {
    const { code, message, data } = thrown.response.data;
    assert.equal(code, mistake.code);
    assert.match(message, /page_size must be a number.*the person is asked/s);
    assert.deepEqual(data, { status: 409, errors: [mistake] });
    return true;
  });
  assert.equal(asked.length, 0);
});

test('errors that need no approval, and calls that work, never ask', async () => {
  const { asked, ask } = answer('accept');
  const offline = new Error('connect ECONNREFUSED');

  await assert.rejects(runWithApproval({ input: {}, call: async () => { throw offline; }, ask }), offline);
  assert.equal(await runWithApproval({ input: {}, call: async () => 'saved', ask }), 'saved');
  assert.equal(asked.length, 0);
});

test('an approval error without a question still says what changes', async () => {
  const { call } = site({ code: 'gb_approval_required', setting: 'visibility', received_value: 'public' });
  const { asked, ask } = answer('accept');

  await runWithApproval({ input: {}, call, ask });
  assert.match(asked[0], /"visibility" to "public"/);

  const unnamed = answer('accept');
  await runWithApproval({ input: {}, call: site({ code: 'gb_approval_required', setting: 'visibility' }).call, ask: unnamed.ask });
  assert.equal(unnamed.asked[0], 'Change "visibility"?');
});

test('a question is one line, whole, with no characters that hide or reorder text', async () => {
  const question = `View "A\nB\u202e\u2066\u061c\u200b\u0007" (ID 5): change "Search Value" from "${'x'.repeat(600)}" to "Bob"?`;
  const { call } = site({ ...FILTER, question });
  const { asked, ask } = answer('accept');

  await runWithApproval({ input: {}, call, ask });
  assert.equal(asked[0], `View "A B" (ID 5): change "Search Value" from "${'x'.repeat(600)}" to "Bob"?`);
});

test('person_approved is hidden only from clients that can ask the person', () => {
  const tools = [
    { name: 'a', inputSchema: { type: 'object', properties: { id: {}, person_approved: {} }, required: ['id'] } },
    { name: 'b', inputSchema: { type: 'object', properties: { id: {} } } },
  ];

  const hidden = hideApprovalInput(tools);
  assert.deepEqual(Object.keys(hidden[0].inputSchema.properties), ['id']);
  assert.equal(hidden[1], tools[1]);
  assert.ok(tools[0].inputSchema.properties.person_approved, 'the stored definition is left alone');

  assert.equal(canAskPerson({ elicitation: { form: {} } }), true);
  assert.equal(canAskPerson({ elicitation: { url: {} } }), false);
  assert.equal(canAskPerson({}), false);
  assert.equal(canAskPerson(undefined), false);
});

/** A WordPress site with one ability that needs approval. */
async function fakeSite({ listsApproval = true } = {}) {
  const bodies = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.url.includes('/gravitykit/v1/abilities')) {
        return send(200, [{
          name: 'gk-gravityview/view-settings-patch',
          mcp_tool_name: 'gv_view_settings_patch',
          description: 'Patch settings',
          input_schema: { type: 'object', properties: { id: { type: 'integer' }, ...(listsApproval && { person_approved: { type: 'array', items: { type: 'string' } } }) } },
          annotations: { readonly: false, destructive: false, idempotent: true },
        }]);
      }
      if (req.url.includes('/view-settings-patch/run')) {
        const { input } = JSON.parse(raw);
        bodies.push(input);
        if (input.person_approved?.includes('show_only_approved')) return send(200, { saved: true });
        return send(409, { code: APPROVAL.code, message: 'Stop and ask them.', data: { status: 409, errors: [APPROVAL] } });
      }
      return send(404, { code: 'rest_no_route', message: 'No route' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { bodies, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function connect(url, capabilities, onAsk) {
  const client = new Client({ name: 't', version: '0' }, { capabilities });
  if (onAsk) client.setRequestHandler(ElicitRequestSchema, onAsk);
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
    stderr: 'ignore',
    env: {
      PATH: process.env.PATH,
      GRAVITYKIT_WP_URL: url, GRAVITYKIT_WP_USERNAME: 'u', GRAVITYKIT_WP_APP_PASSWORD: 'p',
      GRAVITY_FORMS_BASE_URL: url, GRAVITY_FORMS_CONSUMER_KEY: 'u', GRAVITY_FORMS_CONSUMER_SECRET: 'p',
    },
  }));
  return client;
}

const schemaOf = async (client) => (await client.listTools()).tools.find((t) => t.name === 'gv_view_settings_patch').inputSchema.properties;

test('the running server asks a client that shows prompts, and leaves other clients as they were', async () => {
  const wp = await fakeSite();
  const asked = [];
  const asking = await connect(wp.url, { elicitation: {} }, async (request) => { asked.push(request.params); return { action: 'accept', content: {} }; });
  const plain = await connect(wp.url, {});
  try {
    assert.equal((await schemaOf(asking)).person_approved, undefined);
    const saved = await asking.callTool({ name: 'gv_view_settings_patch', arguments: { id: 5 } });
    assert.ok(!saved.isError, JSON.stringify(saved));
    assert.equal(asked.length, 1);
    assert.match(asked[0].message, /nobody approved in the View "Roster"/);
    assert.deepEqual(wp.bodies, [{ id: 5 }, { id: 5, person_approved: ['show_only_approved'] }]);

    assert.ok((await schemaOf(plain)).person_approved);
    const refused = await plain.callTool({ name: 'gv_view_settings_patch', arguments: { id: 5 } });
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /Stop and ask them/);
    const agreed = await plain.callTool({ name: 'gv_view_settings_patch', arguments: { id: 5, person_approved: ['show_only_approved'] } });
    assert.ok(!agreed.isError);
  } finally {
    await asking.close();
    await plain.close();
    wp.close();
  }
});

test('a tool list older than the site still asks the person', async () => {
  const wp = await fakeSite({ listsApproval: false });
  const asked = [];
  const client = await connect(wp.url, { elicitation: {} }, async (request) => { asked.push(request.params); return { action: 'decline' }; });
  try {
    const refused = await client.callTool({ name: 'gv_view_settings_patch', arguments: { id: 5, person_approved: ['show_only_approved'] } });
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /said no/);
    assert.equal(asked.length, 1);
    assert.deepEqual(wp.bodies, [{ id: 5 }]);
  } finally {
    await client.close();
    wp.close();
  }
});

test('an app that claims prompts but shows none saves nothing, and the agent is told why', async () => {
  const wp = await fakeSite();
  const client = await connect(wp.url, { elicitation: {} });
  try {
    const refused = await client.callTool({ name: 'gv_view_settings_patch', arguments: { id: 5, person_approved: ['show_only_approved'] } });
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /this session cannot show prompts.*Nothing was saved/s);
    assert.deepEqual(wp.bodies, [{ id: 5 }]);
  } finally {
    await client.close();
    wp.close();
  }
});
