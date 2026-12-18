import { PROJECT_CHANGED_NOTE } from './project-messages.ts';

const NOT_FROM_OWNER = [
  // What sessionhub types.
  String.raw`\[sessionhub[ \]]`,
  String.raw`Auto-fix: \d+ new `,
  String.raw`CI results: \d+ results? on `,
  // What an agent sends itself about its tasks and its own agents.
  String.raw`<(?:task-notification|agent-message)\b`,
];
const notFromOwner = new RegExp(String.raw`^\s*(?:${NOT_FROM_OWNER.join('|')})`);

/**
 * False for a prompt that sessionhub typed or that an agent sent itself. The start of the
 * prompt is enough.
 */
export function isFromOwner(prompt: string): boolean {
  return !notFromOwner.test(prompt) && !prompt.trimStart().startsWith(PROJECT_CHANGED_NOTE);
}
