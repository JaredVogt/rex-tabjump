# rex-tabjump

A tab jumper for [Rex](https://www.superlogical.com/rex). Press Cmd+J to focus
[Attention](#attention-in-rex-for-mac) when alerts are visible. Otherwise,
Cmd+J opens the picker for all tabs in every session. Type two characters of a
tab's name, then the hint that appears on it, and you are there. It works the
way hop.nvim does.

![The terminal panel listing nine tabs in three sessions, with hints on the words that match the typed letters "re"](docs/terminal-panel.png)

Here `re` has been typed, and each word that contains it shows a hint. There
is also [a web version](#the-web-panel) that shows more about each tab.

You can also rename tabs from the list without visiting them.

## Requirements

- Rex, with the `rex` command on your PATH.
- Node.js 22.18 or later. The panels are TypeScript that Node runs directly.
- For the [web panel](#the-web-panel), install
  [the RexWeb fork](https://github.com/JaredVogt/rexweb). Without RexWeb,
  Cmd+J opens the terminal panel, which doesn't have the sessions outline.
- For the warm picker, keep a checkout of the fork's `fork` branch beside
  `rex-tabjump` or in `~/src/rexweb`. The installer uses the Xcode command
  line tools on macOS 14 or later. Set `REXWEB_SRC` to use another checkout.

## Install

```sh
git clone https://github.com/JaredVogt/rex-tabjump.git
cd rex-tabjump
./install.sh
```

The script links the folder into Rex's config folder as `tabjump`. Then add
this line to `~/.config/rex/init.lua` and run `rex config reload`:

```lua
require("tabjump").setup{}
```

To remove it, run `./install.sh --uninstall` and take that line out again.

## Using it

The panel opens in type mode, with the selection on the tab you are in.

| Key | Type mode | Move mode |
|---|---|---|
| Two letters, then the hint | Jump to that tab | Select that tab |
| Up, Down, Ctrl+P, Ctrl+N | Move the selection | Move the selection |
| `j`, `k` | Search letters | Move the selection, while nothing is typed |
| Enter | Jump to the selected tab | Jump to the selected tab |
| `9` | Jump to the last tab, while nothing is typed | The same |
| Ctrl+R | Rename the selected tab | Rename the selected tab |
| Tab | Group by session or by status | The same |
| Backspace | Undo a letter, then a filter | The same |
| Esc | Go to move mode | Drop a search, then close |

Type two letters to show only tabs whose titles contain that pair.
The letters can occur anywhere in a word, in either case. A single
target opens immediately in type mode. With several matches, type
the highlighted hint or use the arrows and Enter. Backspace removes
the last character and restores the list within your current filters.

Session names and the status words above the list take hints too. Picking a
session shows only its tabs; picking a status shows only tabs in that state.

### The last tab

`9` jumps back to the tab the panel last took you from, so ⌘J 9 twice
flips between two tabs. The panel only knows the jumps it made itself: if
you have since moved to another tab some other way, `9` goes to where its
last jump went instead.

### Renaming

Ctrl+R asks for a name for the selected tab. Enter saves it, Esc cancels and
Ctrl+U clears the line. The panel stays open, so you can rename several tabs.

A name you gave earlier is there to edit. Saving an empty name gives the tab
back the title it would have on its own.

## Options

All are optional. These are the defaults:

```lua
require("tabjump").setup{
  key = "cmd+j",       -- open the panel; false for no shortcut
  node = nil,          -- the node to run the panels with; looked for by default
  columns = 84,        -- the panel's width in characters
  left = 0.25,         -- its left edge, as a fraction of the window's width
  top = 0.12,          -- its top edge, as a fraction of the window's height
  height = 0.7,        -- its height, as a fraction of the window's height
  font_bump = 0,       -- font size steps above your terminal font; 0 for none
  prefer_web = true,   -- use RexWeb for Cmd+J and Attention when installed
  warm_web = true,     -- preload the local WebKit picker for keyboard and palette actions
  web_key = false,     -- optional separate shortcut for All tabs in RexWeb
  web_width = 900,     -- the web panel's width in pixels; 1 or less is a fraction of the window
  rexweb = "~/Applications/RexWeb.app",
  dir = nil,           -- the folder holding tabjump.ts; found by default
  rex = nil,           -- the rex command, for tabs on other hosts; looked for by default
}
```

Without `node`, tabjump uses the first of `/opt/homebrew/bin/node`,
`/usr/local/bin/node`, `~/.local/bin/node` and `/usr/bin/node` that exists,
and otherwise the `node` on the pane's PATH.

## Other hosts

Tabs on the hosts that `rex hosts` lists are in the panel too, under their
session's name followed by `@` and the host. A host takes a couple of
seconds to answer, so its tabs join the list shortly after the panel opens,
and jumping to one takes as long again.

The panel always runs on this machine. Opened from a tab on another host, it
appears in the session here that the panel last saw you in: the one you last
opened it from or jumped to. Closing it without a jump takes you back to the
tab you were on. Tabs on another host show no git
branch.

## The web panel

With [rexweb](https://github.com/JaredVogt/rexweb) installed, Cmd+J
opens the graphical picker. It shows each tab's folder, git
branch, and what its program last said. Restyle it by editing `panel.html`.

### Keeping the picker ready

On macOS, `./install.sh` builds `.build/TabJumpPicker` with the fork's
window placement code. This leaves RexWeb and its browser tabs running.
To rebuild just the picker after updating either checkout, run
`./build-picker.sh && rex config reload`. Reload the config after editing
the page, its artwork or the picker scripts.

When Rex loads your config, it starts one Node process and a hidden
WebKit panel. They load the local tab list once. Cmd+J sends the current
block and client over a private pipe. The panel opens at its last position,
checks the frontmost Rex window and refreshes the list. Jumps and renames
use the tab's host, session and window IDs to check the fresh listing.
Other hosts are queried only when you open the picker.

Closing the picker hides it and cancels outstanding page requests. The
processes exit when Rex exits or shortly after a config reload. They use
no login item. Set `warm_web = false` to release the memory between uses.
The original floating pane still handles remote origins, CLI opens,
Chromium, and opens while the helper is missing or starting. Attention
keeps its own pane and takes priority when visible.

For timing, set `TABJUMP_TIMING` in the Rex server's environment to a
writable log file. The `warm ordered` and `warm focused` lines measure from
the Node worker receiving the shortcut to the native window ordering and
keyboard focus calls returning. Neither measures the screen's first pixels.

![The web panel listing nine tabs in three sessions, with hints on the words that match the typed letters "re"](docs/web-panel.png)

Here `re` has been typed, and each word that contains it shows a hint.

### The sessions outline

When the list is long, press Cmd+J again with the panel open: it lists
the session names alone, each with a key beside it and how many tabs it
holds. A session's key opens it to show its tabs, which get keys of
their own, and the same key closes it again. A tab's key jumps to it.
Sessions take the first keys and tabs the ones after, so opening a
session never changes another's key; with many sessions, tabs get
two-letter keys. Cmd+J or Esc goes back to the full list.

Without RexWeb, Cmd+J uses the terminal picker. You can set a separate
`web_key` for the “Jump to Tab (Web)” action if you want one.

For a background picture, put a file named `background.gif` (or `.png`,
`.jpg`, `.webp`) in this folder.

## Attention in Rex for Mac

Run `node attention-setup.ts install` after installing Tab Jump to start the
listener now and at login. To also answer individual Claude Code, Codex and Antigravity
requests from the panel, use the flags below. Install again after updating
the code to refresh the private copy used by the login service.

```sh
node attention-setup.ts init          # creates ~/.config/rex-tabjump/attention.json
node attention-setup.ts install       # syncs hooks from config and starts the listener
rex config reload
node attention-setup.ts status
```

To drive Attention purely by direct Rex program status (no agent hooks at
all), run `node attention-setup.ts init --status-only` (or pass
`--status-only` to `install`). You can also toggle individual hooks with
`--claude`/`--no-claude`, `--codex`/`--no-codex`, and
`--antigravity`/`--no-antigravity`.

In Codex, open `/hooks` and review the new `PermissionRequest` entry before
using inline replies. Open a new agent session if it hasn't picked up its
updated hooks. The [Codex hook review guide](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)
describes this trust step. No changes to agent permission modes are needed.

A bell or a program reporting blocked, error or done opens a floating
panel at the same top-left position as the regular Tab Jump picker.
It follows the picker's `left` and `top` settings and leaves the keyboard
where it was. It grows toward the bottom of the Rex window as alerts
arrive. When the queue no longer fits, use the wheel, click or drag the
scrollbar, or focus Attention and move with `j` and `k`. The queue shows
the newest event at the bottom with local clock times. Events from
the tab you are viewing, including its other splits, stay in that tab.
Visiting the tab clears its notices. Updates from the same pane keep its
letter and replace the previous notice. The listener starts with new
events and doesn't replay old completions.

Click a row or press **Cmd+J** and the letter beside a tab to jump to its
session, tab and reporting pane. When there are no alerts, Cmd+J opens
the usual all-tabs picker. Click **All tabs** to browse every tab in
the same RexWeb window while alerts are pending.
Click **Attention** or press **Cmd+J** to return to the queue. Escape
returns keyboard focus to the terminal. The listener uses the same width,
background picture and colors as the web picker. With RexWeb unavailable
or `prefer_web = false`, Cmd+J and Attention use the terminal renderer.

| In Attention | Action |
|---|---|
| Yellow letter by a tab | Jump to the pane that reported it |
| Letter by a reply | Send that one reply and return focus |
| `j` / `k` or Down / Up | Move down or up one alert and scroll it into view |
| Return | Open the selected alert |
| `/` and two letters | Find a tab or session, then choose its hint if needed |
| `9` | Return to the previous local tab |
| Escape | Clear a search or give the keyboard back |
| Backspace | Dismiss the selected alert |
| `x` or the close button | Dismiss the queue and release any waiting hooks |

### How replies work

A bell or [Rex program status](https://www.superlogical.com/rex/docs/build/program-status)
can only open a tab. Only an agent hook waiting for a specific answer can
show reply keys. A short Bash request shows the command and directory,
with `y` to allow it once and `n` to deny. Simultaneous requests get their
own letters. Claude Code also supports simple two-choice questions. The
listener never pastes keystrokes into the agent. If a request expires
(30 seconds), is dismissed, cannot be matched safely or needs more space
for review, use the original agent prompt. Opening its tab releases the
hook immediately. A long or complex command may have no reply buttons.

[Claude Code](https://code.claude.com/docs/en/hooks) and
[Codex](https://learn.chatgpt.com/docs/hooks) support request-specific
decisions. For shared Codex processes the listener checks the conversation
ID against the foreground program's Rex resume record. Ambiguous matches
fall back to the original prompt. Antigravity also reports status and
bell events. Its [PreToolUse hook](https://antigravity.google/docs/hooks/)
can offer a one-time choice before a foreground command explicitly asking
to run outside its sandbox. The shown command requires a user response
before the hook returns a decision. Otherwise Antigravity applies its usual
policy. Other Antigravity prompts open in their original tabs. The global
hook lives in `~/.gemini/config/hooks.json` and requires a verified Rex
terminal and Antigravity process to show a reply. When an agent is running
in an automatic approval mode (Claude Code `auto`/`bypassPermissions`/`dontAsk`,
Codex `approvals_reviewer = "auto_review"` or `approval_policy = "never"`,
or Antigravity `auto`/`always-proceed`/`--dangerously-skip-permissions`),
permission hooks defer immediately so the agent is not stalled and phantom
prompts are not shown; if the agent still pauses for human input, Rex
program status opens a jump-to-tab alert.

### Configuring Attention (`~/.config/rex-tabjump/attention.json`)

Hooks and the listener read `~/.config/rex-tabjump/attention.json` live, so
edits take effect immediately without restarting the LaunchAgent. Run
`node attention-setup.ts install` after changing which hooks are enabled to
also add or remove the corresponding entries in each agent's own hook file.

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

- `"mode": "status"` drives every agent purely from Rex's direct program
  status and bell events (no hooks are intercepted). `"mode": "hooks"` enables
  hook replies where configured.
- `"autoMode": "defer"` (default) skips permission hooks when an agent is in
  an automatic approval mode so it is neither stalled nor shown as a phantom
  prompt. Set `"intercept"` to prompt in Tab Jump anyway.
- `"agents"` overrides behavior per agent (`"claude-code"`/`"claude"`,
  `"codex"`, `"antigravity"`/`"agy"`): use `"hooks"`, `"status"`, `"off"`
  (mutes both hooks and status alerts for that agent), or an object with
  `mode`, `permissions`, `questions` (Claude Code), and `autoMode`.
- `"status"` optionally filters direct Rex status alerts (`false` to disable
  passive status notices, or e.g. `{ "bell": false, "done": false }`).

Attention watches sessions on the local Rex server. It uses the Mac app's
last-focused session preference and the session's active tab. With several
Mac windows the most recently focused one is the destination. Remote
Control in Rex is required for switching sessions. Like any floating Rex
pane, alerts and commands are visible to clients viewing that session.

The installer creates a per-user LaunchAgent called
`local.rex-tabjump.attention`. The listener, settings backups and private
socket live in `~/.local/state/rex-tabjump/attention/`. Use
`node attention-setup.ts uninstall` to stop it and remove its login item
and hook entries. It leaves the regular tab picker and settings backups
in place.


## Development

```sh
pnpm install
pnpm test        # tab selection, attention and reply tests
pnpm typecheck
```

- `hop.ts` holds all the behaviour: modes, matching, hints, renaming. It is
  pure, and both panels share it.
- `tabs.ts` reads the tabs from Rex and carries out a jump or a rename.
- `tabjump.ts` is the terminal panel; `tabjump-web.ts` and `panel.html` are
  the web panel. `attention-ui.js` draws live notices using `attention-web.ts`.
- `init.lua` registers the two actions and their shortcuts.

`node tabjump.ts --list` prints the tab list without opening the panel.

## License

MIT. See [LICENSE](LICENSE).
