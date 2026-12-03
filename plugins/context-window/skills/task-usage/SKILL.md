---
name: task-usage
description: Show the elapsed time, token usage, context window and estimated API cost of the last completed task in this local Codex chat.
---

# Review the last completed task

When the user asks to review the last completed task, locate the plugin root two directories above this file. In the local shell, run `node` with the absolute path to `hooks/report.cjs` and pass `--latest`.

Show the summary returned by the script. It selects the latest completed task in the current chat. If any data is unavailable, say which fields are missing. The cost estimate uses standard OpenAI API model token prices in USD.
