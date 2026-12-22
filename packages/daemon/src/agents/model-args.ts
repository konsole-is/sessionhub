import { modelNameSchema, RpcError } from '@sessionhub/protocol';

/**
 * The model name without the spaces around it. Throws for a name that is blank or too long,
 * that holds a control character, or that the agent can read as an option.
 */
export function checkedModel(model: string): string {
  const parsed = modelNameSchema.safeParse(model);
  if (!parsed.success) throw new RpcError(parsed.error.issues[0]!.message, 'invalid');
  return parsed.data;
}

/**
 * The words, with a space before them, that give the agent the model in the variable
 * SESSIONHUB_MODEL, as one argument wherever the template quotes `{model}`. The shell expands
 * the variable, so no character of the model reaches the shell's line editor.
 */
export function modelArgs(template: string): string {
  const placeholder = '{model}';
  let words = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < template.length; i++) {
    if (template.startsWith(placeholder, i)) {
      // Inside quotes, the words close the open quote, add the quoted variable and open it again.
      words +=
        quote === '"'
          ? '""$SESSIONHUB_MODEL""'
          : quote === "'"
            ? `'"$SESSIONHUB_MODEL"'`
            : '"$SESSIONHUB_MODEL"';
      i += placeholder.length - 1;
      continue;
    }
    const char = template[i]!;
    words += char;
    if (char === '\\' && quote !== "'") {
      words += template[i + 1] ?? '';
      i++;
    } else if (quote === null && (char === '"' || char === "'")) quote = char;
    else if (char === quote) quote = null;
  }
  return ` ${words}`;
}
