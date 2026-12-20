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

export const CODEX_INSTRUCTIONS_HEADING = 'SessionHub instructions:';
const instructions = CODEX_INSTRUCTIONS_HEADING + '\n';
export const CODEX_TASK_HEADING = 'SessionHub task:';
const task = `\n\n${CODEX_TASK_HEADING}\n`;

const exampleHeading = new RegExp(
  `(^|\\n[\\t \\r]*\\n)(?=${CODEX_TASK_HEADING.replace(' ', '\\s+')})`,
  'g',
);

export function codexLaunchPrompt(context: string, prompt: string): string {
  // Indent example headings so only the launch boundary separates instructions from the task.
  const body = context.replace(exampleHeading, '$1 ');
  return instructions + body + task + prompt;
}

export function codexTask(prompt: string): string {
  if (!prompt.startsWith(instructions)) return prompt;
  const boundary = prompt.indexOf(task, instructions.length);
  return boundary < 0 ? prompt : prompt.slice(boundary + task.length);
}
