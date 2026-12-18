# TabJump for Rex

Jump to any tab in [Rex](https://www.superlogical.com/rex), even in another
session or on another host. Press **Cmd+J** and type two consecutive
letters from the tab's name. A single match opens
immediately. If several tabs match, press the yellow letter on the one you want.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/web-panel.png">
  <img src="docs/tabjump.gif" alt="Cmd+J lists six tabs. Typing re narrows the list to Cart review, Release notes and Request logs. Pressing s jumps to Release notes in the docs session.">
</picture>

In this example, `re` finds three tabs. The yellow `s` replaces the first
letter of **Release notes**. Press `s` to jump there, then **Cmd+J** and
`9` to jump back.

[Install](#install) · [Shortcuts](#shortcuts) · [Settings and troubleshooting](docs/guide.md) · [Attention](docs/attention.md)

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

## Shortcuts

| Keys | What happens |
| --- | --- |
| **Cmd+J** | Open the picker. Press it again in the web picker to [browse sessions](docs/guide.md#session-outline). |
| Two letters | Find adjacent letters anywhere in a word, ignoring case. Session names and status labels match too. |
| **↑** / **↓** or **Ctrl+P** / **Ctrl+N** | Move the selection. **Enter** opens it. |
| **9** | Jump back while the search is empty. Repeat **Cmd+J**, **9** to switch between two tabs. |
| **Tab** | Group tabs by session or status. |
| **Ctrl+R** | Rename the selected tab without leaving the picker. **Enter** saves. |
| **Backspace** | Undo a search character or remove a filter. |
| **Esc** | Enter move mode so hints select a tab for inspection. Press **Esc** again with an empty search to close. |

## The web panel

The web picker shows each tab's folder, Git branch and latest program
status. On Mac, TabJump keeps the local WebKit panel loaded between
opens and refreshes the list in the background. Tabs on
[other hosts](docs/guide.md#other-hosts) appear as they arrive.

To use the terminal picker even with RexWeb installed, change your setup
line to `require("tabjump").setup{ prefer_web = false }`.
[See all options](docs/guide.md#options), including how to turn off preloading.

## Attention in Rex for Mac

[Attention](docs/attention.md) is optional. It brings bells, completed jobs,
errors and requests from other tabs into one queue. While alerts are visible,
**Cmd+J** focuses the queue. Choose a letter to jump to the pane that reported
it, or click **All tabs** in the web panel to open the picker.

[Update or uninstall](docs/guide.md#update-or-uninstall) · [Development](docs/guide.md#development) · [MIT license](LICENSE)
