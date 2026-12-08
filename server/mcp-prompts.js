/**
 * Tasks' MCP prompts, which Claude Code shows as slash commands and Claude
 * Desktop and claude.ai offer from the connector menu, and the standing
 * instruction they carry.
 *
 * Connecting Tasks is not enough: an assistant only reaches for it when the
 * person names a list. What makes it add things on its own, answer what is
 * pending from Tasks and tick off what gets done is an instruction saved in
 * its own memory or instructions. setup_tasks asks it to save that one.
 *
 * It names Tasks, not its tools: each tool's description already says when it
 * is used, and Cronum Work's four modules' instructions together have to fit in
 * the 1,500 characters ChatGPT keeps.
 *
 * One line per point, unwrapped: Settings shows it to be pasted by hand
 * (`settings.mcp.standingText` in public/i18n, which the smoke test keeps equal
 * to this in en.json), and a hard-wrapped line breaks badly on a phone. The
 * prompt of Cronum Work (its /api/ai-instruction, which cronumstudio.com/work/
 * shows) is made of these lines, read from the catalogs.
 */
export const STANDING_INSTRUCTION = [
  '- When I tell you something I have to do, buy or remember, add it to Tasks in the list that fits; '
    + "ask me which one only if it isn't clear.",
  '- When I ask what I have pending, answer from Tasks, and mark done there what gets done.',
  '- If a tool returns options because a name is ambiguous, ask me which one.',
].join('\n');

const PROMPTS = [
  {
    name: 'setup_tasks',
    title: 'Always use Tasks',
    description: 'Asks the AI to save, with your permission, a standing instruction to use your '
      + 'Tasks lists on its own in every future session.',
    arguments: [],
    text: () => [
      'I want you to use Tasks, my task lists, on your own from now on, also in future sessions.',
      '',
      'If you can keep persistent memory or instructions (a memory, a CLAUDE.md, custom',
      'instructions…), save this instruction there, translated into my language. Show it to me',
      'first and save it only when I confirm. If an instruction about Tasks is already saved,',
      'update it instead of adding a second one.',
      '',
      STANDING_INSTRUCTION,
      '',
      'If you cannot keep anything between sessions, say so and tell me where I can paste it',
      'myself (for example, the project or personal instructions of my AI client).',
    ].join('\n'),
  },
];

/** What the suite's MCP transport asks for: the list, and one with its arguments filled in. */
export const prompts = {
  list: () => PROMPTS.map(({ name, title, description, arguments: args }) => ({
    name, title, description, arguments: args,
  })),
  get(name, args = {}) {
    const prompt = PROMPTS.find((p) => p.name === name);
    if (!prompt) return null;
    const clean = Object.fromEntries(Object.entries(args || {})
      .map(([k, v]) => [k, String(v ?? '').trim().slice(0, 120)]).filter(([, v]) => v));
    return {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text: prompt.text(clean) } }],
    };
  },
};
