/**
 * Changes a person has to approve.
 *
 * An ability that takes `person_approved` refuses such a change with an `*_approval_required` error until that
 * input names the setting. The site cannot tell who filled it in, so when the client can show a prompt
 * (MCP elicitation), this server asks the person and fills it in itself; whatever the agent sent is dropped.
 * Clients without prompts keep the site's own rule: the agent asks in the chat.
 */

const INPUT = 'person_approved';
const APPROVAL_CODE = /_approval_required$/;
// Control characters, and the marks that reorder text, could make a question read as something else.
const HIDDEN_CHARACTERS = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * @param {object|undefined} capabilities The client's capabilities.
 * @returns {boolean}
 */
export function canAskPerson(capabilities) {
  return Boolean(capabilities?.elicitation?.form);
}

/**
 * The tool definitions without `person_approved`, for a client whose person answers the prompt instead.
 *
 * @param {object[]|null} definitions
 * @returns {object[]}
 */
export function hideApprovalInput(definitions) {
  return (definitions ?? []).map((definition) => {
    if (!definition?.inputSchema?.properties?.[INPUT]) return definition;
    const { [INPUT]: _hidden, ...properties } = definition.inputSchema.properties;
    return { ...definition, inputSchema: { ...definition.inputSchema, properties } };
  });
}

function needsApproval(error) {
  return APPROVAL_CODE.test(error?.code ?? '') && typeof error.setting === 'string';
}

/** The errors in a refused call: the changes that need approval, and everything else wrong with it. */
function splitErrors(error) {
  const body = error?.response?.data;
  const listed = body?.data?.errors;
  const errors = Array.isArray(listed) && listed.length > 0 ? listed : [{ ...body?.data, code: body?.code, message: body?.message }];
  return { changes: errors.filter(needsApproval), mistakes: errors.filter((e) => !needsApproval(e)) };
}

/**
 * The refusal for a call that also has mistakes, without the approval errors: their message tells the agent to
 * ask and to send `person_approved`, which this server does itself.
 */
function withoutApprovalErrors(error, mistakes) {
  const { response } = error;
  const [first] = mistakes;
  const message = `${first.message ?? 'The request was refused.'} Nothing was saved. Fix this and send the whole request again; the person is asked about the changes that need their approval then.`;
  return Object.assign(new Error(message), {
    response: {
      ...response,
      data: { code: first.code, message, data: { ...first.data, status: first.status ?? response.data.data?.status, errors: mistakes } },
    },
  });
}

function questionFor({ question, setting, received_value: value }) {
  const text = typeof question === 'string' && question.trim() !== ''
    ? question
    : `Change "${setting}"${value === undefined ? '' : ` to "${typeof value === 'string' ? value : JSON.stringify(value)}"`}?`;
  // View titles and values come from the site and the agent: one line each, so none can pose as another question.
  return text.replace(/\s+/g, ' ').replace(HIDDEN_CHARACTERS, '').trim();
}

function promptFor(changes) {
  const questions = changes.map(questionFor);
  if (questions.length === 1) return questions[0];
  return `Approve all ${questions.length} changes?\n${questions.map((q) => `- ${q}`).join('\n')}`;
}

/**
 * Runs an ability call, asking the person about each change the site wants approved.
 *
 * @param {object}   options
 * @param {object}   options.input The agent's input.
 * @param {Function} options.call  Runs the ability with the input it is given.
 * @param {Function} options.ask   Shows the person a message; resolves to `{ action: 'accept'|'decline'|'cancel' }`.
 * @returns {Promise<unknown>} The ability's result.
 */
export async function runWithApproval({ input, call, ask }) {
  const { [INPUT]: _fromAgent, ...request } = input ?? {};
  const approved = [];

  for (;;) {
    try {
      return await call(approved.length > 0 ? { ...request, [INPUT]: [...approved] } : request);
    } catch (error) {
      const { changes: refused, mistakes } = splitErrors(error);
      if (refused.length === 0) throw error;
      // The agent fixes its mistakes before the person is asked. A site can still find one after they say yes,
      // and then the corrected call asks again: an approval covers one call.
      if (mistakes.length > 0) throw withoutApprovalErrors(error, mistakes);

      // A site can name the changes over several refusals, so ask about the ones not asked about yet.
      const changes = refused.filter((change) => !approved.includes(change.setting));
      if (changes.length === 0) throw error;

      const action = await ask(promptFor(changes)).then((answer) => answer?.action, () => 'cancel');
      if (action !== 'accept') {
        const settings = changes.map((change) => change.setting).join(', ');
        const reason = action === 'decline' ? 'The person was asked and said no' : 'The prompt asking the person got no answer: they closed it, or this session cannot show prompts';
        throw new Error(`${reason}. Nothing was saved. Do not send the change to ${settings} again unless they ask for it; leave it out to save the rest.`);
      }
      approved.push(...changes.map((change) => change.setting));
    }
  }
}
