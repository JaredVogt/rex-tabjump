# Attention in Rex for Mac

[Back to TabJump](../README.md) · [Setup](#setup) · [Keys](#keys) · [Configuration](#configuration) · [Alert types](#alert-types) · [Uninstall](#update-or-remove-attention)

Attention collects alerts from other tabs on your local Rex server. A bell,
a finished job, an error or a program waiting for input can open the queue
without taking your keyboard. Press **Cmd+J** to focus it, then press the
letter next to a tab to jump to the exact pane that reported the event.

![Attention shows a completed site build and a cart test command awaiting a decision. The tab keys are a and s, and the reply keys are n and y.](attention.png)

Here `a` opens the finished site build and `s` opens the cart review.
The **Deny** and **Allow once** buttons appear only for a pending request
from an agent hook. You can use Attention without enabling replies.

## Setup

[Install TabJump](../README.md#install) first. Run these commands from
the `rex-tabjump` folder. Choose one setup below for a new installation.
If you already have an [Attention config](#configuration), edit it and
skip `init`, which refuses to overwrite an existing file by default.

Both setups install a per-user login service, `local.rex-tabjump.attention`,
and start it immediately. **Other clients viewing the same Rex session can
see the floating panel, including commands and working directories.**

### Alerts only

Use this to jump to a tab and answer any prompts there. It uses terminal
bells and [Rex program status](https://www.superlogical.com/rex/docs/build/program-status).

```sh
node src/attention-setup.ts init --status-only
node src/attention-setup.ts install
rex config reload
node src/attention-setup.ts status
```

### Alerts with inline replies

The starter config enables Claude Code permissions and two-choice questions,
Codex permissions, and status alerts for Antigravity. Review the generated
file before installing the hooks.

```sh
node src/attention-setup.ts init
```

After reviewing `~/.config/rex-tabjump/attention.json`, run the following.

```sh
node src/attention-setup.ts install
rex config reload
node src/attention-setup.ts status
```

The installer syncs TabJump's hook entries with the config. It saves a
backup before changing an existing settings file.

| Agent | Settings file | Supported replies |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/hooks) | `~/.claude/settings.json` | Bash permissions and simple two-choice questions |
| [Codex](https://learn.chatgpt.com/docs/hooks) | `~/.codex/hooks.json` | Bash permissions |
| [Antigravity](https://antigravity.google/docs/hooks/) | `~/.gemini/config/hooks.json` | Eligible foreground commands explicitly requesting execution outside the sandbox |

In Codex, open `/hooks` and [review the new PermissionRequest hook](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks).
Start a new agent session if it hasn't picked up the changes.

### Check that it works

Look for `running` in the status output. To try a bell, run
`sleep 5 && printf '\a'` in one Rex tab and switch to another tab on
the same Mac before the five seconds pass. The first tab should appear in
the queue. Press **Cmd+J** and its letter to return to it.

With RexWeb installed, alerts open in a RexWeb panel. If its page can't
connect in 5 seconds (12 once RexWeb has accepted the panel), the plain
terminal panel opens instead. An alert that arrives 30 seconds or more
after that tries RexWeb again. Each switch and its reason is recorded in
`~/.local/state/rex-tabjump/attention/listener.log`.

The listener watches new events only. It skips the entire tab you're
viewing, including its other splits. With several Mac windows, it uses
the most recently focused session and that session's active tab.

## Keys

| While Attention has focus | What happens |
| --- | --- |
| Letter beside a tab | Jump to the reporting pane. |
| **j** / **k** or **↓** / **↑** | Select the next or previous alert. |
| **Enter** | Open the selected alert. |
| **/** and two letters | Search tabs and sessions. A single match opens immediately. |
| **9** | Return to the previous local tab. |
| Letter beside a reply | Send that one answer and return focus. |
| **Esc** | Clear the search or return the keyboard to the terminal. |
| **Backspace** | Edit a search or dismiss the selected alert. |
| **x** or the close button | Dismiss the queue and release waiting hooks. |

The newest event is at the bottom. A pane's status updates keep its letter.
Visiting a tab clears its notices. Use the wheel or drag the scrollbar to
browse a long queue.

In the web panel, click **All tabs** to open the regular picker. Click
**Attention** or press **Cmd+J** to return to the queue while alerts remain.
Without RexWeb, or with `prefer_web = false`, the queue uses the terminal
renderer. The regular picker and Attention share the width and position
[settings](guide.md#options).

## Spoken alerts

Turn on **Speak** at the bottom of the web panel, or click it in the terminal
panel's header, and this Mac reads each new alert aloud, such as "Rebuild index
in API is done." It uses the system voice from **System Settings →
Accessibility → Read & Speak** and is off by default. To set it with no alert
on screen, run one of these from the TabJump folder.

```sh
node src/attention-setup.ts speak on
node src/attention-setup.ts speak off
```

Anything that raises an alert is spoken, so the [alert types](#alert-types)
settings apply to both. Only the tab, session and kind of alert are read out,
never the program's message. An alert you visit or dismiss before its turn is
skipped. Turning **Speak** off stops the voice immediately.

## How replies work

Check the command and directory before choosing a reply. The first
permission request normally uses `y` for **Allow once** and `n` for **Deny**.
Simultaneous requests have distinct keys. Follow the letters on the card.

The listener sends the answer to the waiting hook and never types into
an agent's terminal. Opening the tab releases the hook immediately. If a
request expires after 30 seconds, is dismissed, can't be matched to a
pane or needs more room for review, use the original prompt. The agent's
normal policy applies when TabJump gives no decision.

For shared Codex processes, the listener checks the conversation ID against
the foreground program's Rex resume record. An ambiguous match leaves the
decision in the original tab. Antigravity replies require a verified Rex
terminal and Antigravity process.

## Configuration

The config lives in `~/.config/rex-tabjump/attention.json`, or under
`$XDG_CONFIG_HOME/rex-tabjump/` if set. The listener and hooks read edits
live. Run `node src/attention-setup.ts install` again after changing which hooks
are enabled so each agent's settings match.

```json
{
  "mode": "hooks",
  "autoMode": "defer",
  "agents": {
    "claude-code": { "mode": "hooks", "permissions": true, "questions": true },
    "codex": { "mode": "hooks", "permissions": true },
    "antigravity": "status"
  }
}
```

| Setting | Choices |
| --- | --- |
| `mode` | Default for agents without overrides. Use `status` for alerts only or `hooks` for replies. |
| `agents` | Override each agent with `hooks`, `status`, `off` or an object like those above. `off` mutes both hooks and direct status alerts for that agent. Aliases include `claude` and `agy`. |
| `autoMode` | `defer` skips permission hooks during automatic approval. `intercept` offers the prompt anyway. Each agent can override this setting. |
| `status` | Choose which [alert types](#alert-types) to show from Rex program status and terminal bells. |

Automatic modes include Claude Code's `auto`, `bypassPermissions` and
`dontAsk`, Codex's `approvals_reviewer = "auto_review"` or
`approval_policy = "never"`, and Antigravity's `auto`, `always-proceed`
and `--dangerously-skip-permissions`. If an agent still pauses, its Rex
status can alert you.

To sync hook entries for one install, use `--status-only` to remove all
TabJump hooks, or pass `--claude` / `--no-claude`, `--codex` / `--no-codex`
or `--antigravity` / `--no-antigravity` to `install`. These flags leave
the JSON config unchanged. For lasting changes, edit the file first.
Without a config or flags, `install` leaves existing hook entries alone.

### Alert types

All seven types are enabled by default. To silence completion notices and
terminal bells while keeping questions and errors, add this top-level
`status` setting alongside `mode` and `agents` in `attention.json`.

```json
{
  "status": {
    "done": false,
    "bell": false
  }
}
```

Omitted types stay enabled. Changes apply to new alerts as soon as you save.

| Key | Panel label | When it appears |
| --- | --- | --- |
| `done` | Done | A program reports that its task finished. |
| `error` | Error | A program reports an error. |
| `question` | Has a question | An agent is waiting for an answer. |
| `permission` | Needs permission | An agent is waiting for approval. |
| `auth` | Sign in | A program needs you to authenticate. |
| `blocked` | Waiting | A program is waiting without specifying a question, permission request or sign-in. |
| `bell` | Terminal bell | A terminal in another tab rings its bell. |

Each key works independently. For example, `"blocked": false` still lets
questions, permission requests and sign-in alerts through. Set
`"status": false` to silence all seven types.

**Inline replies have separate controls.** An agent hook can still offer a
reply when its corresponding status alert is muted. To keep alerts but
answer in the agent's tab, set that agent's mode to `"status"`. To mute
both its program status and hooks, use `"off"`. Run
`node src/attention-setup.ts install` after changing hook settings.

## Update or remove Attention

The service runs a private copy of the scripts. After updating the checkout,
run `node src/attention-setup.ts install` to refresh that copy. The listener log,
settings backups, scripts and private socket live under
`~/.local/state/rex-tabjump/attention/`.

Run `node src/attention-setup.ts uninstall` to stop the service and remove its
login item and TabJump hook entries. This leaves the regular picker, config
and backups in place.
