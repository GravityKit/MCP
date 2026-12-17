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
const MAX_QUESTION_LENGTH = 500;

/**
 * @param {object|undefined} capabilities The client's capabilities.
 * @returns {boolean}
 */
export function canAskPerson(capabilities) {
  return Boolean(capabilities?.elicitation?.form);
}

/**
 * @param {object|undefined} definition A tool definition.
 * @returns {boolean}
 */
export function takesApproval(definition) {
  return Boolean(definition?.inputSchema?.properties?.[INPUT]);
}

/**
 * The tool definitions without `person_approved`, for a client whose person answers the prompt instead.
 *
 * @param {object[]|null} definitions
 * @returns {object[]}
 */
export function hideApprovalInput(definitions) {
  return (definitions ?? []).map((definition) => {
    if (!takesApproval(definition)) return definition;
    const { [INPUT]: _hidden, ...properties } = definition.inputSchema.properties;
    return { ...definition, inputSchema: { ...definition.inputSchema, properties } };
  });
}

/**
 * The changes a refused call needs approval for. Empty when anything else is wrong with the call: the agent
 * fixes that first, so the person is asked once, about the change that will be saved.
 */
function changesToApprove(error) {
  const body = error?.response?.data;
  const listed = body?.data?.errors;
  const errors = Array.isArray(listed) && listed.length > 0 ? listed : [{ code: body?.code, ...body?.data }];
  const allNeedApproval = errors.every((e) => APPROVAL_CODE.test(e?.code ?? '') && typeof e.setting === 'string');
  return allNeedApproval ? errors : [];
}

function questionFor({ question, setting, received_value: value }) {
  const text = typeof question === 'string' && question.trim() !== ''
    ? question
    : `Change "${setting}" to "${typeof value === 'string' ? value : JSON.stringify(value)}"?`;
  // View titles and values come from the site and the agent: one line each, so none can pose as another question.
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_QUESTION_LENGTH ? `${line.slice(0, MAX_QUESTION_LENGTH)}…` : line;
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
      // A site can name the changes over several refusals, so ask about the ones not asked about yet.
      const changes = changesToApprove(error).filter((change) => !approved.includes(change.setting));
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
