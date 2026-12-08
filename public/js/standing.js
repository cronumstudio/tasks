/**
 * What Settings shows of Tasks under Your AI, and where its website is: the same on its own and in
 * Cronum Work, where every module's are listed together. The page passes these to the kit
 * (settings.js) and server/module.js declares them to the host. Keys of the catalogs.
 *
 * The instruction to paste into the assistant's own instructions (its English text is
 * STANDING_INSTRUCTION in server/mcp-prompts.js; the smoke test keeps them equal).
 *
 * Under it, in Cronum Work and on its own, what to say to the assistant, one ask for each kind of
 * person Tasks is for as the website shows them (STANDING_MORE).
 * On its own also the prompt that saves this instruction (STANDING_SETUP): in Cronum Work one
 * prompt says every module's, so a module's own would only confuse (standingMore).
 */
const EXAMPLES = ['home', 'freelance', 'team', 'trip', 'morning', 'agent'];

export const STANDING = 'settings.mcp.standingText';

const ASK = [
  'settings.mcp.examplesTitle',
  ...EXAMPLES.map((k) => [`settings.mcp.examples.${k}`, `settings.mcp.examples.${k}Ask`]),
];

export const STANDING_MORE = Object.freeze([...ASK]);

export const STANDING_SETUP = 'settings.mcp.standingPrompt';

/** What goes under the instruction: in Cronum Work (`host`) STANDING_MORE, on its own with STANDING_SETUP too. */
export function standingMore(host) {
  return host ? STANDING_MORE : Object.freeze([...ASK, STANDING_SETUP]);
}

export const SITE = 'https://cronumstudio.com/work/tasks/';
