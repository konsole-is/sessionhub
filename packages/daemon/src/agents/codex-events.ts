export const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest',
  'Stop',
  'Interrupt',
  'SessionEnd',
] as const;

const instructions = 'SessionHub instructions:\n';
const task = '\n\nSessionHub task:\n';

export function codexLaunchPrompt(context: string, prompt: string): string {
  return instructions + context + task + prompt;
}

export function codexTask(prompt: string): string {
  if (!prompt.startsWith(instructions)) return prompt;
  const boundary = prompt.indexOf(task, instructions.length);
  return boundary < 0 ? prompt : prompt.slice(boundary + task.length);
}
