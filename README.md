# Context Window for Codex

Context Window adds a summary to the Codex hook notification when a local task finishes. It shows elapsed time, total and cached token usage, and an estimated cost at standard OpenAI API prices. When the session records a context limit, the summary also shows the last model request's input as a share of that limit.

> Context Window · 2m 44s · 1,100 tokens (1,000 input, 400 cached, 100 output) · ≈ $0.00224 USD (Standard API) · gpt-6.2-sol · Last input 1,000 / 475,000 (0.2%)

## Install from GitHub

Use a current [Codex CLI](https://learn.chatgpt.com/docs/cli) with plugin and hook support, Git with access to this repository, and Node.js 18 or later on your `PATH`.

1. Add the marketplace and install the plugin.

   ```sh
   codex plugin marketplace add https://github.com/nolarth/codex-context-window.git
   codex plugin add context-window@context-window-local
   ```

2. In the Codex desktop app, open **Settings → Hooks**. In the CLI, enter `/hooks`. Review and trust the **Stop** hook from **Context Window**. Codex skips the hook until you approve it. [Codex hooks documentation](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)
3. Start a new **local** Codex chat and run a short task. Open the Stop hook result to see the summary. To see the last completed task again, mention the `task-usage` skill in that chat.

### Install from a checkout

If your GitHub session is already authenticated with GitHub CLI, you can clone the repository and add it as a local marketplace instead.

```sh
gh repo clone nolarth/codex-context-window
cd codex-context-window
codex plugin marketplace add .
codex plugin add context-window@context-window-local
```

Both installation methods use the `context-window-local` marketplace name. To switch from an existing local marketplace to GitHub, run `codex plugin marketplace remove context-window-local` before adding the GitHub URL. Review the installed hook again if Codex asks.

## Update or uninstall

To update a GitHub marketplace installation, refresh its snapshot and reinstall the plugin. Codex may ask you to review the hook after an update.

```sh
codex plugin marketplace upgrade context-window-local
codex plugin add context-window@context-window-local
```

For a local checkout, run `git pull` in the checkout and then run `codex plugin add context-window@context-window-local`.

To uninstall, run `codex plugin remove context-window@context-window-local`. To remove the marketplace entry too, run `codex plugin marketplace remove context-window-local`.

## How measurements work

- A task is a Codex conversation turn. The automatic timer runs from the recorded start to the Stop hook. When reviewing a past task, the plugin uses the recorded completion duration when available.
- Token usage is summed over the model requests recorded in that turn. Cached reads are part of input tokens. Reasoning is included in output tokens. Subagents with separate session logs are excluded.
- Cost is a USD estimate based on the [bundled price table](plugins/context-window/hooks/prices.json). The standard rate and long-context threshold are applied per request. Cache writes use the 30-minute rate. Tool charges, speed and hosting premiums, taxes, and subscription credits are outside the estimate. Models missing from the price table still show token usage when a record is available. [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
- The context figure uses the last request's input token count. The task total includes tokens from all recorded requests and can exceed the context limit.
- The plugin reads the local Codex session transcript and prints the summary on the same machine. It makes no network requests and needs no API key. It requires a local transcript.
