# TabJump for Rex

Jump to any tab in [Rex](https://www.superlogical.com/rex), even in another
session or on another host. Press **Cmd+J** and type two consecutive
letters from the tab's name. A single match opens immediately. If several
tabs match, press the yellow letter on the one you want.

Know the session but forgot the tab name? Press **Cmd+J twice** in Rex to
[browse sessions](#browse-sessions) in the web picker. On Mac, optional
[agent alerts](#attention-in-rex-for-mac) bring up TabJump automatically
when a job finishes or an agent needs an answer.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/web-panel.png">
  <img src="docs/tabjump.gif" alt="Cmd+J lists six tabs. Typing re narrows the list to Cart review, Release notes and Request logs. Pressing s jumps to Release notes in the docs session.">
</picture>

In this example, `re` finds three tabs. The yellow `s` replaces the first
letter of **Release notes**. Press `s` to jump there, then **Cmd+J** and
`9` to jump back.

[Install](#install) · [Configuration](#configuration) · [Shortcuts](#shortcuts) · [Browse sessions](#browse-sessions) · [Agent alerts](#attention-in-rex-for-mac) · [Troubleshooting](docs/guide.md#troubleshooting)

## Install

You need [Rex](https://www.superlogical.com/rex/docs/installation) with `rex`
on your PATH and **Node.js 22.18 or later**. On Mac, enable
[Remote Control](https://www.superlogical.com/rex/docs/reference/mac-settings)
under **Settings → General → Client Info** so TabJump can switch sessions.

### Web picker on macOS

For a fresh install on macOS 14 or later, you also need the Xcode command
line tools and `jq`. Run these commands from the folder where you keep projects.
Keep the two checkouts side by side so TabJump can build the preloaded picker.

```sh
git clone --branch fork https://github.com/JaredVogt/rexweb.git
./rexweb/install.sh
git clone https://github.com/JaredVogt/rex-tabjump.git
cd rex-tabjump
./install.sh
```

Already using [the RexWeb fork](https://github.com/JaredVogt/rexweb)?
Skip the first two commands. If you keep its source elsewhere, run
`REXWEB_SRC=/path/to/rexweb ./install.sh` for the last step.

<details>
<summary><strong>Terminal picker only</strong></summary>

The terminal picker uses the same search, hints and rename keys. You can
skip RexWeb, Swift and `jq`. A message about the warm picker being
unavailable is expected without the RexWeb source.

```sh
git clone https://github.com/JaredVogt/rex-tabjump.git
cd rex-tabjump
./install.sh
```

![The terminal picker after typing re, with three matching tabs and the hints a, s and d.](docs/terminal-panel.png)

</details>

### Enable the shortcut

The installer links the checkout into your Rex config folder. Keep it
in place. For either picker, add this line to `~/.config/rex/init.lua` once.

```lua
require("tabjump").setup{}
```

Save the file, then check and reload it from a terminal.

```sh
rex config check && rex config reload
```

With two or more tabs open in Rex, press **Cmd+J**, select another tab with **↓**
and press **Enter**. If the picker doesn't open or the jump fails,
[check the installation](docs/guide.md#troubleshooting).

## Configuration

| Default file | What to change |
| --- | --- |
| `~/.config/rex/init.lua` | Edit `require("tabjump").setup{...}` for [shortcuts, panel size, backgrounds and preloading](docs/guide.md#options). |
| `~/.config/rex-tabjump/attention.json` | Choose [which alerts appear](docs/attention.md#alert-types) and [which agents can offer inline replies](docs/attention.md#configuration). Only needed for custom Attention settings. |

After editing `init.lua`, run `rex config check && rex config reload`.
Attention reads alert filters live. If you change which hooks are enabled,
run `node src/attention-setup.ts install` from the TabJump folder to sync them.
New to Attention? Start with the [setup guide](docs/attention.md#setup).

## Shortcuts

| Keys | What happens |
| --- | --- |
| **Cmd+J** | Open the picker, or focus the [alert queue](#attention-in-rex-for-mac) if it's visible. |
| **Cmd+J** again in the web picker | Show [just the sessions](#browse-sessions). Press a session's yellow key to expand its tabs. |
| Two letters | Find adjacent letters anywhere in a word, ignoring case. Session names and status labels match too. |
| **↑** / **↓** or **Ctrl+P** / **Ctrl+N** | Move the selection. **Enter** opens it. |
| **9** | Jump back while the search is empty. Repeat **Cmd+J**, **9** to switch between two tabs. |
| **Tab** | Group tabs by session or status. |
| **Ctrl+R** | Rename the selected tab without leaving the picker. **Enter** saves. |
| **Backspace** | Undo a search character or remove a filter. |
| **Esc** | Enter move mode so hints select a tab for inspection. Press **Esc** again with an empty search to close. |

## Browse sessions

Press **Cmd+J** to open the web picker, then **Cmd+J** again to hide
the tabs. You'll see just the session names, tab counts and yellow keys.

![The session outline with docs expanded to show Release notes and Site build. Checkout and api stay collapsed.](docs/outline.png)

In this example, press **s** to expand **docs**. Only its two tabs appear.
Press **g** to jump to **Release notes**, or **s** again to collapse **docs**.
You can expand several sessions at once. Their keys stay the same.

You can also click a session heading to expand or collapse it. Press
**Cmd+J** or **Esc** to return to the full tab list.

## Attention in Rex for Mac

With **Attention** enabled, TabJump pops up automatically when an agent
in another local tab finishes a task, asks a question, requests permission,
needs you to sign in or reports an error. Terminal bells also trigger alerts.
You can keep typing in your current pane until you're ready to respond.

![The Attention queue shows a completed Codex site build and a Claude Code request to run the cart tests.](docs/attention.png)

While the queue is visible, **Cmd+J** focuses it. In the example above,
press **a** to see the completed build or **s** to jump straight to the
pane asking for permission. Visiting a tab clears its alerts.

- **Esc** returns the keyboard to your terminal and leaves the queue open.
- **All tabs** opens the web picker while alerts are pending. Click
  **Attention** or press **Cmd+J** to return to the queue.
- **Inline replies** require agent hooks. The example shows **n** to deny
  the command and **y** to allow it once. Claude Code can also show
  two-choice questions you can answer right in the panel.

Attention is optional and runs at login once installed. Choose
[alerts only](docs/attention.md#alerts-only) to answer prompts in their
original tabs, or [enable inline replies](docs/attention.md#alerts-with-inline-replies).

## The web panel

The web picker shows each tab's folder, Git branch and latest program
status. On Mac, TabJump keeps the local WebKit panel loaded between
opens and refreshes the list in the background. Tabs on
[other hosts](docs/guide.md#other-hosts) appear as they arrive.

To use the terminal picker even with RexWeb installed, change your setup
line to `require("tabjump").setup{ prefer_web = false }`.
[See all options](docs/guide.md#options), including how to turn off preloading.

[Update or uninstall](docs/guide.md#update-or-uninstall) · [Development](docs/guide.md#development) · [MIT license](LICENSE)
