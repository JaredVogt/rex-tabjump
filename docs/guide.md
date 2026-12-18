# Using TabJump

[Install TabJump](../README.md#install) · [Options](#options) · [Troubleshooting](#troubleshooting) · [Attention](attention.md)

## Finding a tab

Press **Cmd+J** to open the picker in **type mode**. The selection starts on
your current tab. Type two adjacent letters from any word in a title.
Capitalization doesn't matter.

![The web picker after typing re. Three of six tabs match. The hints are a for Cart review, s for Release notes and d for Request logs.](web-panel.png)

The yellow hint covers the start of the matching letters. In this example
`re` followed by `a` opens **Cart review**. Use the hints you see on screen.
They depend on the matches, and a long list can have two-letter hints.
If there's only one target, the second search letter picks it automatically.

You can also match session names and the status labels above the list.
Picking a session filters its tabs. Picking a status such as **blocked**
toggles that filter. Use **Tab** to regroup the list. **Backspace** undoes
a hint or search character, then clears the status and session filters in
that order.

### Move mode

Press **Esc** to clear the search and enter move mode. Now a match selects
the row and leaves the picker open. This is useful if you want to check a
branch or rename a tab before jumping.

| Keys | Type mode | Move mode |
| --- | --- | --- |
| Two letters and a hint if needed | Jump to the match | Select the match |
| **j** / **k** with an empty search | Start a search | Move down / up |
| **Esc** | Enter move mode | Clear the search, or close if empty |

In either mode, **↑** and **↓** move the selection, **Ctrl+P** and **Ctrl+N**
do the same, and **Enter** opens the selected tab. Once you start typing,
`j` and `k` can be search letters or hints in either mode.

### The last tab

Press **9** with an empty search to reverse your last jump.
For example, jump from **Payment form** to **Release notes**. Now
**Cmd+J** followed by **9** takes you back to **Payment form**.
Repeat to return to **Release notes**. If you use Rex to switch to a third
tab, **9** takes you to the last tab you chose with TabJump.

### Renaming

Select a tab and press **Ctrl+R**. An existing custom name is ready to edit.
**Ctrl+U** clears the line. **Enter** saves, and **Esc** cancels. Save an
empty name to restore the automatic title. The picker stays open so you can
rename several tabs in a row.

## Session outline

With the web picker open, press **Cmd+J** again. Each session has a key.
Press it to expand that session, then press a tab's key to jump. The same
session key collapses it again. You can also click the headings or rows.

![The web outline with docs expanded. The session key is s, and g opens Release notes.](outline.png)

Here `s` expands **docs**, then `g` opens **Release notes**. Session keys
stay the same as you expand more sessions. **Cmd+J** or **Esc** returns
to the full list. If you've entered part of a hint, **Esc** clears it first.

## Other hosts

TabJump lists the machines in `rex hosts`. Local tabs appear first. Remote
tabs arrive under headings such as `api @devbox`. Listing them or jumping
to one can take a few seconds. Git branches are shown for local folders only.

The picker runs on your machine. If you open it from a remote tab, it uses
the local session where TabJump last saw you, when available. Closing it
without jumping returns you to the remote tab. You only need to install
TabJump locally.

## Options

Replace your setup line in `~/.config/rex/init.lua` with the settings you
want. For example, this gives the terminal and web pickers separate shortcuts.

```lua
require("tabjump").setup{
  key = "cmd+j",
  prefer_web = false,
  web_key = "cmd+shift+u",
}
```

Run `rex config check && rex config reload` after editing. If you use
`REX_CONFIG` or `XDG_CONFIG_HOME`, edit the config file reported by
`rex config check`.

| Option | Default | Effect |
| --- | --- | --- |
| `key` | `"cmd+j"` | Focus visible Attention alerts or open the picker. Set to `false` to leave it unbound. |
| `prefer_web` | `true` | Use RexWeb when installed for the main shortcut and Attention. |
| `web_key` | `false` | An optional second shortcut for the web picker, including All tabs in a web alert. |
| `warm_web` | `true` | Preload the local WebKit picker when available. |
| `web_width` | `900` | Web width in CSS pixels. Values up to 1 are fractions of the window width. |
| `columns` | `84` | Terminal picker width in characters. |
| `font_bump` | `0` | Extra font size steps in the terminal picker. |
| `left` | `0.25` | Horizontal offset as a fraction of the window width. |
| `top` | `0.12` | Vertical offset as a fraction of the window height. |
| `height` | `0.7` | Fraction of the window height used by the picker. |
| `node` | Auto | Path to the Node.js executable that runs the panels. |
| `rex` | Auto | Path to the local Rex CLI. |
| `rexweb` | `"~/Applications/RexWeb.app"` | Path to the RexWeb app. |
| `background` | `nil` | The web panel's background: a picture, video or GLSL shader file. See below. |
| `dir` | Auto | The TabJump checkout (the folder holding `init.lua`). |

TabJump looks for Node in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`
and `/usr/bin`, in that order, then tries `node` on the PATH.

### Backgrounds

The web panel can draw a picture, a looping video or a GLSL shader behind
the tab list. Name the file with the `background` option, as a path
relative to the checkout (or starting with `/` or `~`):

```lua
require("tabjump").setup{ background = "shaders/julia.frag" }
```

The extension says what the file is:

| Extension | Drawn as |
|-----------|----------|
| `.gif` `.png` `.jpg` `.jpeg` `.webp` | A picture. Animated GIFs play. |
| `.mp4` `.m4v` `.mov` | A muted, looping video. |
| `.frag` `.glsl` | A shader, drawn on the GPU at 30 frames a second. |

Set `background = false` for none. Without the option, TabJump looks in
the checkout for `background.mp4`, then `background.gif` (or `.png`,
`.jpg`, `.jpeg`, `.webp`), which is also the fallback if the video won't
play.

The panel checks the file each time it opens, so editing it or re-pointing
a symlink shows on the next open. Changing the option itself needs a Rex
config reload.

Shaders follow [Shadertoy](https://www.shadertoy.com)'s conventions: define
`mainImage(out vec4 color, in vec2 pixel)` and read `iResolution`, `iTime`
and `iFrame`. Shaders that use textures or sound aren't supported.
[shaders/julia.frag](../shaders/julia.frag) is an example. A shader that
doesn't compile leaves the plain background and logs the error, with its
line number, to the web inspector's console.

A video costs far less than an animated GIF to play. To convert one:

```sh
ffmpeg -i background.gif -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p \
  -c:v hevc_videotoolbox -tag:v hvc1 -b:v 1M \
  -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv -an background.mp4
```

The web styles live in [panel.html](../src/panel.html).
Reload the Rex config after editing the page, scripts or artwork.

## Keeping the picker ready

The macOS installer builds `.build/TabJumpPicker` from [Picker.swift](../src/Picker.swift)
and the RexWeb fork's window placement code. The helper runs separately
from your RexWeb browser panes.

When the config loads, Node starts a local HTTP server and preloads the
page and local tabs in a hidden WebKit panel. The shortcut sends the
current pane and client over a private pipe. TabJump shows the panel at
its previous position, checks the frontmost Rex window and refreshes the
list. It checks jumps and renames against the fresh list by host, session
and window ID. Closing hides the panel and cancels pending page requests.

The worker exits when the Rex server exits or shortly after a config
reload. It adds no login item. Set `warm_web = false` if you prefer to free
the memory between uses. The original floating pane handles CLI opens,
remote origins, Chromium and opens while the helper is missing or starting.
[Attention](attention.md) uses a separate pane.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Cmd+J does nothing | Try **Jump to Tab** in the Rex command palette. Check `rex config check` for errors, reload with `rex config reload`, and look for another binding using the same key. |
| The picker opens but switching fails | Enable [Remote Control](https://www.superlogical.com/rex/docs/reference/mac-settings) in Rex on the Mac. The app must be running. |
| A terminal picker opens instead of the web picker | Check `prefer_web`, the `rexweb` path and the [RexWeb fork installation](https://github.com/JaredVogt/rexweb#install). |
| Every local open creates a floating pane | Check `warm_web` and the WebKit engine. Rebuild from the fork's `fork` branch with the command below. |
| The panel reports a Node error | Check `node --version`. Set `node` to an absolute path to Node 22.18 or newer if Rex finds another version. |
| A remote tab is missing | Check `rex hosts` and allow time for a reply. Hosts that don't answer contribute no tabs. |

Run this from the TabJump checkout to rebuild the helper without restarting
RexWeb. Substitute the location of your RexWeb checkout.

```sh
REXWEB_SRC=/path/to/rexweb ./build-picker.sh && rex config reload
```

## Update or uninstall

Run `git pull --ff-only && ./install.sh` in the TabJump checkout to update.
The installer links this folder into the Rex config directory. Keep the
checkout in place and rerun the installer if you move it. If you use
Attention, [refresh its installed copy](attention.md#update-or-remove-attention)
as well.

To remove TabJump, [uninstall Attention](attention.md#update-or-remove-attention)
first if you enabled it. Remove the TabJump setup block from your Rex config,
then run `./install.sh --uninstall` and `rex config reload`. RexWeb can stay
installed.

## Development

```sh
pnpm install
pnpm test
pnpm typecheck
```

Run `node src/tabjump.ts --list` to print the tab list without opening a picker.
To measure preloading and reopens, set `TABJUMP_TIMING` in the Rex server's
environment to a writable log path. The `warm ordered` and `warm focused`
timings start when Node receives the shortcut. They end when the window
ordering and keyboard focus calls return. Screen presentation happens separately.

- [init.lua](../init.lua) registers the picker, web and Attention actions.
- [hop.ts](../src/hop.ts) handles selection and hints for both renderers.
- [tabs.ts](../src/tabs.ts) reads tabs, switches sessions and renames tabs.
- [tabjump.ts](../src/tabjump.ts) draws the terminal picker.
- [tabjump-web.ts](../src/tabjump-web.ts) serves [panel.html](../src/panel.html).
  [warm-picker.ts](../src/warm-picker.ts) connects the worker and the native panel.
- [attention-web.ts](../src/attention-web.ts) connects the listener to
  [attention-ui.js](../src/attention-ui.js).
