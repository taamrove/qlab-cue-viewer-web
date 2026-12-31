# qlab-cue-viewer-web

Static web viewer. Subscribes to `relay-server` and renders the current QLab cue full-screen — designed to be opened on a phone, monitor, or projector anywhere with internet.

## Dev

```sh
npm install
cp .env.example .env.local   # point at your relay
npm run dev
```

## Configure at runtime

You can override relay settings via URL params so a single deploy can serve multiple shows:

```
https://viewer.example.com/?relay=wss://relay.your-domain.tld&token=…&channel=qlab-show-1
```

## Custom cues

Cues that live in the viewer, not in the QLab workspace, timed relative to the song QLab is playing. Open them with the **★** button in the top bar (next to ☰ and ◐).

- **Anchoring.** A custom cue is tied to an **item**: the QLab cue that *is* the song, usually its audio or video file. It is identified by QLab uniqueID, so renaming the cue or file doesn't detach it. Its time is that cue's own position: `at` is seconds into the file. That way songs that play one after another inside one group (SHOW 2 → LaVieEnRose, then Fever) never share a clock. Cues made before this, tied to a whole song group, keep working on the group's clock.
- **Any song, any time.** The song picker lists the songs of the open cue list (from the workspace message), grouped by their group, with ● playing and ▸ next up. You can add cues and to-dos to a song that isn't playing.
- **Stamp.** Press **Stamp** (or <kbd>Space</kbd> while the panel is open) during rehearsal to drop a cue at the current song time, then name it. This is much faster than typing times.
- **Phases.** Each cue goes upcoming → **warning** (amber countdown, default 10 s) → **NOW** (instant cues) or a progress bar (cues with a length) → fades out. State is computed purely from the song clock, so reloading mid-song lands in the right place and never resurrects past cues.
- **Song clock.** Each song group with a cue actually ticking gets its own clock, with the same formula as the playhead (preWait + elapsed once the action runs). It is extrapolated between snapshots so countdowns tick at 10 Hz. Snapshots carry no "paused" flag and the bridge re-sends a paused show's frozen state on its 1 s heartbeat, so the clock only extrapolates while show time actually advances, and a monotonic clamp stops it flickering backwards. During a song transition both songs' custom cues run on their own clocks, and Stamp targets the song that started most recently.

### Pre-cues (to-dos before a song)

Each song can have a **Before this song** to-do list (in the ★ drawer). While that song is **next up**, its to-dos show on the **Next up** card above the timeline, with tick-boxes. Next up means the first song after the one playing; when nothing plays, it's QLab's playhead (or the first song in the group the playhead is on). When the song starts, the card moves on to the following one.

When working out what's next, the card skips items that belong to the current song: ones already in their pre-wait (they fire on their own), and ones in a running group whose window has passed (finished). QLab reports those as 0/0, the same as a song waiting for its GO.

Ticking a to-do off is saved for everyone. Shared to-dos need the editor password to tick, like any shared edit.

### Who sees what

| | Visible to | Who can create/edit |
|---|---|---|
| **Everyone** (★ teal) | all viewers of the show | anyone with the **editor password** (relay `EDITOR_TOKEN`, defaults to the relay token) |
| **Only me** (◆ violet) | only you | anyone, since they only affect themselves |

Private cues are tied to a random **private key** stored in this browser. Copy it under *Access* and paste it on another device (*Use another…*) to see the same private cues there. The relay only stores a hash of the key.

### Message to everyone

With the editor password unlocked, the **★** drawer starts with **Message to everyone**: type a short message (max 200 characters) and press Enter or **Send**. It appears live as a banner at the top of every viewer of the show, yours too, with the time it was sent. Anyone who opens the show later sees it as well.

Readers press **Got it**, which tells the relay and then hides the banner on their device. If it can't be sent, the banner stays and says so. Editors see how many have answered, on the banner and in the drawer: *Got it: 4 of 6 screens*. It is a count only, no names, and readers don't see it. The total is the screens open now plus any that answered and left. The device it was sent from isn't counted, and has a plain **Dismiss** instead. A screen is a browser's private key, so two tabs, or two devices sharing a key, are one.

The message stays up until an editor presses **Clear for everyone**. There is one at a time: a new one replaces the old one, shows again for everyone and starts the count from zero. It is stored in the relay as a shared item of kind `message`, with receipts (see the relay-server README). With an older relay it still works, without the count.

### Filters

The **⚲** button (Filter) changes only what *you* see on this device. You can toggle QLab cues, shared cues and your private cues, and hide whole departments. Filters are remembered per show code.

Cues are stored by `relay-server` (see its README, "Items"). Nothing is written to QLab.

### Timeline groups

QLab group modes decide what counts as "a song". In a **timeline** group
(mode 3) every item starts on the group's GO, offset by its own pre-wait, so
the items are one piece of music on one clock: the group is the song. Custom
cues and to-dos attach to the group, their times count from the group's GO
(lining up with the QLab lanes, which sit at their pre-waits), and the group
is one entry in the song picker, the Next up card and the cue list. Groups in
other modes (sequence, playlist, random) open up, and each audio/video item
inside is its own song, as before.

The viewer reads modes from the bridge's workspace message, which needs a
bridge that fetches `/cue_id/<id>/mode` per group (QLab's `/cueLists` reply
doesn't include it). With an older bridge every group looks like a list and
nothing changes. Cues already tied to an item inside a timeline keep working
on that item's clock and show as *Inside timeline "…"* in the picker, where
**Move** puts them on the group (add the item's pre-wait as the shift).

## Demo mode

Try the viewer without QLab, the bridge or the relay. Open any deploy with `?demo`, or build the single-file demo page:

```sh
npm run build:demo               # → demo/qlab-demo.html (one self-contained file)
npm run build:demo -- --fragment # body fragment for hosts that add their own <html>/<head>
```

Demo mode swaps the relay socket for `src/demo.js`, which simulates both ends:

- **A three-song QLab show** that behaves like the macOS bridge. It polls at 4 Hz, suppresses unchanged snapshots but re-sends them on the 1 s heartbeat, reports finished child cues as 0/0, and publishes the workspace cue list for the panel. A transport bar gives you Pause, Restart song, Next song and Stop/GO.
- **The relay's cue store** with the same rules: shared cues need the editor password (`demo`), and private cues are per browser. Cues persist in this browser's storage. *Reset cues* restores the seeded examples.

Demo cues stay in the browser you made them in. To test sharing between devices, use the real relay.

## Tests

```sh
npm test      # unit tests for the cue timing / filter / clock logic (node:test)
```

## Build & deploy

```sh
npm run build   # → dist/
```

Static output — drop into Cloudflare Pages / Netlify / Vercel / any static host.

## Timecode

When the bridge is receiving decoded timecode from the [LTC Tap](../qlab-ltc-au)
plug-in, the topbar shows it. Between snapshots the readout is advanced from the
local clock — timecode is a pure function of elapsed time, so it resyncs cleanly
on every snapshot instead of stepping at the bridge's 4 Hz poll rate. It goes
dim and freezes when playback stops, and when snapshots dry up entirely.

**LTC out** plays timecode from this device's own audio output, chasing the
show — headphone jack into whatever needs it. Generation runs in an
AudioWorklet, on the audio thread, so it keeps running at the right rate even
when the tab is backgrounded and normal timers get throttled. It free-runs on
the audio clock and only jumps when it drifts more than two frames from the
show, rather than inheriting the jitter of a feed that has crossed the internet.

It is **not a sync reference.** The timecode reaching the browser has been
through a 4 Hz poll and a WebSocket round trip, so it lands in the region of the
show, not frame-locked to it. Chase things with it; don't lock to it.

### Choosing the output device

The **LTC out** button has a device selector beside it, so the timecode can go
to a specific interface output instead of the laptop speakers. It calls
`AudioContext.setSinkId()`, and if the chosen device disappears — an interface
unplugged mid-show — it falls back to the default output rather than going
silently mute.

**This needs the page served over https.** On a plain-http origin the whole
`mediaDevices` API is absent, so the selector hides itself and LTC plays to the
system default. `http://10.10.20.201:8766` is therefore default-output only;
use the TLS hostname to pick a device. Safari doesn't implement `setSinkId` at
all, and hides the selector for the same reason.

Device *names* stay hidden until the page has been granted audio permission, so
the list offers "Show device names…" which asks for it once and then relabels.

### Offsetting the timecode

Two controls sit beside the readout, and both apply to the LTC output as well
as the display:

- **ms** — compensates for transport delay. The bridge's 4 Hz poll, the relay
  round trip and the network all sit between the show and this screen.
- **f** — a whole-frame shift, for when the timecode itself needs trimming
  against what the rest of the rig expects. It follows the show's frame rate,
  so two frames stays two frames at 25 or 30 fps.

Both persist per channel, and the boxes turn orange whenever either is
non-zero — a silent offset is a lie about where the show is, and the next
person to debug a timecode discrepancy should be able to see it immediately.

The offset only applies while timecode is running. Once playback stops, the
last frame that played is simply the truth, and running it forward would show
a frame the show never reached.

Hovering the controls reports the combined shift in both ms and frames, plus a
measured end-to-end delay taken from the bridge's own timestamp. That figure is
a hint, never applied automatically — it is only meaningful if both machines
have a sane clock.

## The workspace panel

`☰` in the top bar shows the cue list beside the timeline, so the shape of the
show stays visible instead of only whatever happens to be running.

It shows **only the cue list QLab currently has open**, named in the panel
heading. A show workspace usually carries a library and helper lists alongside
the one being performed, and listing all of them buries the one that matters.
The bridge reports `currentCueListID` on every snapshot, so the panel follows
the moment you switch lists in QLab.

Three states are distinguished, because when you're watching a show rather than
driving it all three matter:

| | |
| --- | --- |
| **running** | orange fill — playing now. The parent group lights up too, which is what makes the song heading show rather than only the audio cue inside it |
| **playhead** | `▸` and an orange bar — standing by, what GO fires next |
| **selected** | a quiet grey highlight — someone clicked it. Deliberately understated: it says "highlighted", not "about to happen" |

The panel scrolls to keep the most important of those centred: the playing cue,
else whatever is standing by.

Each row also carries what someone away from the QLab machine would otherwise
have to ask for: **duration**, QLab's **cue colour**, a **flag** marker, and a
**disarmed** tag. Disarmed is spelled out rather than left to a subtle style —
a cue that won't fire is the most useful thing to notice from the back of a
room, and it is never hidden.

Group durations are the **longest** child, not the sum. A song group holds an
audio cue and a video cue that play together, so summing reports a three-minute
song as six.

QLab's cue-list reply carries no durations, so the bridge fetches them a slice
at a time across polls — the list fills within a second or two and then stays
current without asking for hundreds of properties a second.

**follow** can be turned off. Even with it on, the panel only scrolls when the
running cue actually changes: scroll away to look at something else and it
stays where you put it until the show moves on.

The structure arrives as its own message (`{ ts, workspace }`) rather than
riding along with every snapshot — it is far larger and changes only when the
workspace is edited. The bridge re-sends it on change and on a slow heartbeat,
because the relay caches only the most recent message per channel, so a viewer
joining mid-show would otherwise never receive a structure that happens not to
be changing.
