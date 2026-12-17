import type { AgentConfig } from '@sessionhub/protocol';
import { DEFAULT_AGENTS, RpcError } from '@sessionhub/protocol';
import { ANY_CONTROL_CHARACTER } from '../sessions/terminal-input.ts';

/** The longest model name. */
const MODEL_LIMIT = 200;

/** Throws for a model name that is empty, too long, or that the agent can read as an option. */
export function rejectUnsafeModel(model: string): void {
  if (!model) throw new RpcError('the model must not be empty', 'invalid');
  if (model.length > MODEL_LIMIT)
    throw new RpcError(`the model must not be longer than ${MODEL_LIMIT} characters`, 'invalid');
  if (ANY_CONTROL_CHARACTER.test(model))
    throw new RpcError('the model must not hold control characters', 'invalid');
  if (model.startsWith('-')) throw new RpcError('the model must not start with "-"', 'invalid');
}

/**
 * The arguments that choose the model of the agent called `agent`, with `{model}` in them, or
 * undefined when the agent takes no model. An agent without its own `model` arguments takes
 * those of the built-in agent with the same name and command.
 */
export function modelTemplate(agent: string, agentConfig: AgentConfig): string | undefined {
  if (agentConfig.model !== undefined) return agentConfig.model;
  const builtIn = Object.hasOwn(DEFAULT_AGENTS, agent) ? DEFAULT_AGENTS[agent] : undefined;
  return builtIn?.command === agentConfig.command ? builtIn.model : undefined;
}

/**
 * The words, with a space before them, that give the agent the model in the variable
 * SESSIONHUB_MODEL. The shell expands the variable, so no character of the model reaches the
 * shell's line editor.
 */
export function modelArgs(template: string): string {
  return ` ${template.replaceAll(/(["']?)\{model\}\1/g, '"$SESSIONHUB_MODEL"')}`;
}
