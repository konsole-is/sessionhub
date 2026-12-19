# Jump to a Codex prompt from Activity

The terminal sidebar already lists the owner's prompts. In a running Codex session, clicking one should bring that occurrence into view. Back to the latest should restore live output.

Codex CLI 0.179.0 responds to the same history keys as Claude Code. Reuse the terminal search so repeated prompts, cancellation and missing history behave consistently. Recognize Codex through the command parser that handles profiles and wrappers. Match sent prompts, skip the composer and recognize the task heading when Sessionhub prepends instructions. Sending keys to a shell is unsafe, so only send keys on the alternate screen. In normal mode, search the xterm buffer by absolute line number and scroll it locally. Verify a launch heading against the enclosing prompt before accepting a match.

The terminal may have discarded old messages. Use the existing missing message notice. This change leaves Overview, shell tabs and transcript storage alone.
