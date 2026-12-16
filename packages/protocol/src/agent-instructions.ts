/** The instructions that every agent session that sessionhub starts gets, until the owner changes them. */
export const DEFAULT_AGENT_INSTRUCTIONS = [
  'You run inside sessionhub, a desktop app in which the owner follows the work of each session.',
  'Keep that view current with the sessionhub MCP tools, as the sessionhub skill describes:',
  'report your status, explain the files you change, and add the pull requests and issues you open.',
  'Where these instructions and your global instructions disagree, follow these instructions.',
].join(' ');

/** The rule that the instructions get while auto-fix is on, until the owner changes it. */
export const DEFAULT_AUTO_FIX_RULE = [
  'sessionhub watches the pull requests and issues of this session, and sends new review feedback',
  'to this session as messages that start with [sessionhub comment N ...].',
  'Do not run a review loop of your own: do not request reviews, and do not read the pull request',
  'again and again for new comments. Answer each entry with reply_to_comment, or with ask_owner',
  'when it needs the decision of the owner.',
].join(' ');

/** The settings that make up the instructions. */
export interface AgentInstructionSettings {
  agentInstructions: string;
  reviews: { autoFix: boolean; autoFixRule: string };
}

/**
 * The instructions that an agent session gets when it starts: the owner's general text, and the
 * auto-fix rule while auto-fix is on, each without the blank space around it. An empty string
 * when both are empty.
 */
export function agentInstructionsText(settings: AgentInstructionSettings): string {
  const parts = [settings.agentInstructions.trim()];
  if (settings.reviews.autoFix) parts.push(settings.reviews.autoFixRule.trim());
  return parts.filter(Boolean).join('\n\n');
}
