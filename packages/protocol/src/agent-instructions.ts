/** The instructions that every agent session that sessionhub starts gets, until the owner changes them. */
export const DEFAULT_AGENT_INSTRUCTIONS = [
  'You run inside sessionhub, a desktop app in which the owner follows the work of each session.',
  'You may call the sessionhub MCP tools without asking the owner for permission.',
  'Follow the sessionhub skill to keep that view current.',
  'Report your status, explain the files you change, and add the pull requests and issues you open.',
  'Where these instructions and your global instructions disagree, follow these instructions.',
].join(' ');

/** The rule that the instructions get while auto-fix is on, until the owner changes it. */
export const DEFAULT_AUTO_FIX_RULE = [
  'sessionhub watches the pull requests and issues of this session, and sends new review feedback',
  'to this session as messages that start with [sessionhub comment N ...].',
  'Request reviews only when the owner asks. If the owner asks for repeated reviews, request',
  'the next one after addressing the feedback. Do not poll the pull request for new comments.',
  'Answer each entry with reply_to_comment, or with ask_owner when it needs the decision of the owner.',
].join(' ');

/** The rule that the instructions get while CI results are on, until the owner changes it. */
export const DEFAULT_CI_RULE = [
  "sessionhub watches the checks of this session's pull requests, and tells this session when all",
  'checks on the latest commit finish, in messages that start with [sessionhub checks ...].',
  'Do not watch CI yourself: after a push, end the turn with end_turn, waiting_for "external",',
  'and wait for that message.',
].join(' ');

/** The instructions under each CI result message, until the owner changes them. */
export const DEFAULT_CI_INSTRUCTIONS = [
  'For a failed check, search its log file with grep or a similar tool. Do not read the whole file.',
  'Fix the cause and push. If the failure needs the owner, such as a broken runner or a check that',
  'your change does not touch, end the turn with end_turn, waiting_for "answer", and a question.',
  'A pass needs no answer: go on with the work.',
].join(' ');

/** The settings that make up the instructions. */
export interface AgentInstructionSettings {
  agentInstructions: string;
  reviews: { autoFix: boolean; autoFixRule: string; ciResults: boolean; ciRule: string };
  /** Without GitHub reads, no CI result can arrive, so the CI rule is left out. */
  hosts: { github: { enabled: boolean } };
}

/**
 * The instructions that an agent session gets when it starts: the owner's general text, the
 * auto-fix rule while auto-fix is on, and the CI rule while CI results are on, GitHub is read
 * and the agent tracks turns, each without the blank space around it. An empty string when all are empty.
 */
export function agentInstructionsText(
  settings: AgentInstructionSettings,
  agent: { tracksTurns: boolean },
): string {
  const parts = [settings.agentInstructions.trim()];
  if (settings.reviews.autoFix) parts.push(settings.reviews.autoFixRule.trim());
  if (settings.reviews.ciResults && settings.hosts.github.enabled && agent.tracksTurns)
    parts.push(settings.reviews.ciRule.trim());
  return parts.filter(Boolean).join('\n\n');
}
