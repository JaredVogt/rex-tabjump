# To do

## Phone notifications

- [ ] **Send alerts to my phone.** Have the Attention listener send each new
  alert to a push service, alongside the panel and speech.
  - Only Rex's developers can send notifications as the Rex app. Their own
    push support is [accepted but "a little way off"](https://discord.com/channels/1546797889009881158/1562899915489808545).
  - Choose Pushover, ntfy or Bark. Tab and session names pass through the
    service unless it's self-hosted.
  - Send the tab, session and kind of alert, never the program's message.
  - Keep any API key out of the repo, and make this a separate switch from Speak.

- [ ] **Tap a notification to open its tab in Rex on iOS.**
  - Rex for iOS has no deep links yet. Watch
    [the open request](https://discord.com/channels/1546797889009881158/1573640281969000468)
    for `rex://` links to a session or pane.
  - Possible workaround, untested: the notification runs an Apple Shortcut
    that opens Rex, then calls a small endpoint on the Mac over Tailscale. The
    Mac runs `session.select` on the phone's Rex client.
  - It needs Remote Control turned on in Rex for iOS, and Rex in the
    foreground. A user reports that `session.select` works on iPhone, but it
    [picks the tab, not the exact pane](https://discord.com/channels/1546797889009881158/1582076342470705312).
  - Test first: does the phone reconnect quickly enough after the Shortcut
    opens Rex for the switch to work?
  - The endpoint must accept only my devices, and only a known alert ID.
