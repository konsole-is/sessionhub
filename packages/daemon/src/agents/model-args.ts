import type { AgentConfig } from '@sessionhub/protocol';
import { DEFAULT_AGENTS, RpcError } from '@sessionhub/protocol';
import { ANY_CONTROL_CHARACTER } from '../sessions/terminal-input.ts';

/** The longest model name. */
const MODEL_LIMIT = 200;

/**
 * The model name without the spaces around it. Throws for a name that is blank or too long,
 * that holds a control character, or that the agent can read as an option.
 */
export function checkedModel(model: string): string {
  if (model.length > MODEL_LIMIT)
    throw new RpcError(`the model must not be longer than ${MODEL_LIMIT} characters`, 'invalid');
  if (ANY_CONTROL_CHARACTER.test(model))
    throw new RpcError('the model must not hold control characters', 'invalid');
  const trimmed = model.trim();
  if (!trimmed) throw new RpcError('the model must not be empty', 'invalid');
  if (trimmed.startsWith('-')) throw new RpcError('the model must not start with "-"', 'invalid');
  return trimmed;
}

/** Model arguments that hold `{model}`, or undefined for blank arguments or arguments without it. */
function usable(template: string | undefined): string | undefined {
  return template?.includes('{model}') ? template : undefined;
}

/**
 * The arguments that choose the model of the agent called `agent`, with `{model}` in them, or
 * undefined when the agent takes no model. An agent without its own usable `model` arguments
 * takes those of the built-in agent with the same name and command.
 */
export function modelTemplate(agent: string, agentConfig: AgentConfig): string | undefined {
  const own = usable(agentConfig.model);
  if (own !== undefined) return own;
  const builtIn = Object.hasOwn(DEFAULT_AGENTS, agent) ? DEFAULT_AGENTS[agent] : undefined;
  return builtIn?.command === agentConfig.command ? usable(builtIn.model) : undefined;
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
