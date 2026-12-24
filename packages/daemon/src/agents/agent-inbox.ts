/**
 * Where a running agent takes messages without typed input, so that a message does not mix
 * with the text in its input box.
 */
export interface AgentInbox {
  /** Opens the inbox for one message. Null when the agent cannot take one this way now. */
  open(): Promise<OpenInbox | null>;
}

/** An open inbox. Call `send` or `close` once. */
export interface OpenInbox {
  /** Closes the inbox. False means refusal. A rejection means delivery is uncertain. */
  send(text: string): Promise<boolean>;
  close(): void;
}
