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

export function codexLaunchPrompt(context: string, prompt: string): string {
  // Indent example headings so only the launch boundary separates instructions from the task.
  const body = context
    .split('\n')
    .map((line, i, lines) =>
      line.trimEnd() === CODEX_TASK_HEADING && i > 0 && !lines[i - 1]!.trim() ? ' ' + line : line,
    )
    .join('\n');
  return instructions + body + task + prompt;
}

export function codexTask(prompt: string): string {
  if (!prompt.startsWith(instructions)) return prompt;
  const boundary = prompt.indexOf(task, instructions.length);
  return boundary < 0 ? prompt : prompt.slice(boundary + task.length);
}
