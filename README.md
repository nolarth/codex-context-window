# Context Window for Codex

Context Window is a live usage table in the right-hand panel of a local Codex chat. It adds up completed tasks, elapsed task time, input and output tokens, cached input, and estimated OpenAI API cost for that conversation.

| Metric | Example chat total |
| --- | ---: |
| Completed tasks | 2 |
| Elapsed task time | 4m 35s |
| Total tokens | 198,520 |
| Estimated API cost | $0.084 |

## Install from GitHub

Use a current [Codex Desktop](https://learn.chatgpt.com/docs/app) with MCP App content tabs, the [Codex CLI](https://learn.chatgpt.com/docs/cli), and Node.js 18 or later on your `PATH`. Git needs access to this repository.

```sh
codex plugin marketplace add https://github.com/nolarth/codex-context-window.git
codex plugin add context-window@context-window-local
```

## Open the panel

1. Open a local chat in Codex Desktop. From the conversation's content-tab menu, open **Context Window**. You can also ask Codex to open Context Window for the current chat.
2. Use split view to keep the table beside the conversation.
3. Keep the tab open while you send more tasks. The table checks for changes every few seconds. Completed tasks appear in the cumulative totals as soon as Codex writes their records.

The panel reads existing history when it opens, so reopening it restores the totals for that chat. Each chat has its own totals. The `0.2.0` panel works without a `Stop` hook or per-task chat notifications. [Conversation panel reference](https://developers.openai.com/plugins/build/extensions) · [Split view](https://learn.chatgpt.com/docs/browser#arrange-tabs-and-chat)

### Install from a checkout

```sh
gh repo clone nolarth/codex-context-window
cd codex-context-window
codex plugin marketplace add .
codex plugin add context-window@context-window-local
```

Both installation methods use the `context-window-local` marketplace name. To switch an existing local marketplace to the GitHub source, remove the marketplace entry with `codex plugin marketplace remove context-window-local` and then use the GitHub installation commands above.

## Update or uninstall

Refresh the GitHub marketplace snapshot and install the new version.

```sh
codex plugin marketplace upgrade context-window-local
codex plugin add context-window@context-window-local
```

For a local checkout, run `git pull` in the checkout and then run `codex plugin add context-window@context-window-local`. Reopen the panel after updating.

To uninstall, run `codex plugin remove context-window@context-window-local`. To remove the marketplace entry too, run `codex plugin marketplace remove context-window-local`.

## How measurements work

- A task is a completed Codex conversation turn. Elapsed task time sums recorded turn durations and excludes time between tasks.
- Usage sums recorded model requests from each completed turn. Cached input is a subset of input, and reasoning is included in output. An unfinished or interrupted turn and subagents with separate logs are outside these totals.
- Cost uses the [bundled Standard API price table](plugins/context-window/prices.json), with the long-context threshold applied per model request. Cache writes use the 30-minute rate. Tool charges, speed and hosting premiums, taxes, and subscription credits are outside the estimate. The panel marks the estimate as partial when a completed task lacks usage or pricing.
- The last request's context figure compares its input to the recorded context limit. The cumulative token total can exceed that limit because it includes many requests.
- The plugin reads the current chat's local session log through a local MCP process. The panel refreshes through Codex's MCP App bridge. It needs no API key or network connection and returns aggregate usage only.
