# Isang Bala Ka Lang — Phase 1 prototype

A camera blaster-tag game that runs in the phone's browser. Each player wears a printed badge.
You aim the crosshair at another player's badge and fire. The server applies damage, ammo,
reloads, eliminations and respawns. To reload, point the camera at the ground.

This phase answers two questions before we build the real app: **is it fun**, and **are hits
detected reliably**.

## Run it

```bash
npm install
npm start
```

The server prints two addresses:

| Address | Use it for |
|---|---|
| `http://localhost:3000` | Testing on this computer with a webcam (Space = fire, R = reload, 1–3 = weapons) |
| `https://<your-LAN-IP>:3443` | Phones on the **same Wi-Fi**. Phones only allow camera access over HTTPS |

The first time a phone opens the HTTPS address it shows a certificate warning, because the
server uses its own certificate. Tap **Advanced → Proceed** (Android Chrome) or **Show details →
visit this website** (iPhone Safari).

If Windows asks whether to allow Node.js through the firewall, allow it on **private networks**.

## Playtest checklist

Full host guide with drills, match plan and a notes sheet: **[PLAYTEST.md](PLAYTEST.md)**.

1. Print badges from `print/badges-1-to-6-large.pdf` (or `http://localhost:3000/markers`): large size,
   100% scale, matte paper. Tape one flat to the chest and one to the back.
2. Every player opens the HTTPS address, enters the **same room code**, and picks the badge
   number they're wearing.
3. In the lobby, practise aiming. The badge outline turns red when you're locked on.
4. The host taps **Start match**. Matches last 5 minutes, or end when someone reaches 15 eliminations.

## Two ways to play: Badges or Body

The host picks the mode in the lobby, and can also switch on **Red vs Blue** teams.

| | **Badges** | **Body** |
|---|---|---|
| What you aim at | The printed badge (with a forgiving area around it) | Anywhere on the person: **head ×2 damage**, body ×1, arms/legs ×0.7 |
| How the game knows who it is | Badge number | 1. a badge, if one is visible on them · 2. in Red vs Blue, the **colour of their top** · 3. their **outfit**, scanned in the lobby · 4. in a 1-vs-1, the only opponent |
| Range (at the crosshair) | ~3–4 m (6–7 m with Long-range) | ~1–11 m, up to ~15 m with high-contrast clothes |
| Needs | Printed badges | Each player scanned once by someone else; **distinct coloured tops** work best |
| When unsure | – | Shows **UNIDENTIFIED** and does no damage. It never guesses |

Body mode does **not** look for faces. It finds body points (head, shoulders, hips, limbs) and
reads clothing colours. To avoid "ghost" people in leaves or patterned walls, a detection only
counts with confident head and shoulder points and human proportions (head above the shoulders,
sensible torso length). In tests on 54 person-free views, this removed every ghost and kept
every real person.

**Red vs Blue in Body mode:** wear a clear **red or blue top** matching your team in the lobby.
The game reads the shirt colour, so with one player per team nothing else is needed. With two or
more on a team, also scan each other so teammates can be told apart (different trousers or
sleeves help). Navy, royal, denim, maroon and crimson all count; white, black, grey, green and
patterned tops don't. If a scan shows someone's top doesn't match their team, the game says so.

**Never a wrong name:** if any player who could be the person in view hasn't been scanned yet,
the game names nobody and says who still needs a scan ("scan Bob first").

**Body mode setup:** in the lobby, each player taps **Scan** next to someone else's name, points at
them from 2–4 m with their whole body in view, and holds still for about 2 seconds (the person turns
slowly so the back gets scanned too). Rescan if the light changes a lot (shade ↔ sun).

What tests showed (synthetic clothing + two real photos, headless browser, not yet real phones):
- Coloured outfits are recognised even at half brightness. **White, grey and black outfits** turn
  "unidentified" when the light is 40–50% darker than at the scan, but they are never confused
  with another player.
- Two players in the same outfit are always "unidentified". Give one of them a badge, or a
  different top.
- The body model only finds people who fill a decent part of its input, so the game cycles three
  views centred on the crosshair (full view, 75% crop, 33% crop). People far from the crosshair are
  only found when they're close.

## How it works

```
phone camera ─► Web Worker (ArUco badge detection, ~25 fps)
                     │ badges + positions
                     ▼
crosshair (screen centre) inside the badge's hit area? ──► "fire" {weapon, badge, size}
                                                                │  WebSocket
                                                                ▼
                                         Node server: validates ammo, fire rate, alive,
                                         spawn shield → applies damage → broadcasts
```

- **Server-authoritative.** Phones *report* what they aimed at. The server decides ammo, damage,
  eliminations and the match clock, so a modified client can't set anyone's health.
- **Damage falloff.** The badge's apparent size in the frame stands in for distance. Each
  weapon has its own curve (`public/js/config.js`):

  | Distance | Pulse Pistol | Ion Rifle | Scatter Blaster |
  |---|---|---|---|
  | up to 1.5 m | 25 | 11 | 70 |
  | 2 m | 25 | 11 | 42 |
  | 3 m | 19 | 10 | 14 |
  | 4 m | 16 | 9 | 14 |
  | 5 m | 15 | 8 | 14 |

  Everyone should wear the same badge size, or damage won't be fair.
- **Long-range mode** alternates two scans of the same cost: the whole view, and the middle
  of the view at full camera resolution. A far badge under the crosshair gets about 2× the
  pixels without slowing detection down.
- **Forgiving hitbox.** The dashed outline around a badge is the area that counts as a hit.
  It scales per weapon.
- **Tilt reload.** If the phone lies flat (camera facing the ground) for 0.35 s, the game reloads.
  You then have to raise the phone before another reload can trigger.

| File | What it does |
|---|---|
| `public/js/config.js` | Weapons and game rules, shared by phone and server. **Tune balance here.** |
| `server/game.js` | Room and match rules (ammo, damage, kills, respawn, end of match) |
| `server/server.js` | Web server, WebSocket, HTTPS certificate |
| `public/js/main.js` | Game screen, controls, effects |
| `public/js/vision.js`, `detect-worker.js`, `badge-detector.js` | Camera and badge detection |
| `public/js/geometry.js` | Aiming math (hit test, distance) |
| `public/js/body.js` | Body mode: hit zones, distance from body size, outfit signatures and matching |
| `public/js/pose.js` | Body tracking (MediaPipe Pose, runs on the phone; model in `public/models/`) |
| `public/js/tilt.js` | Point-down-to-reload |
| `public/js/audio.js` | Synthesised sounds and vibration |
| `public/markers.html` | Printable badges (ready-made PDFs in `print/`) |
| `server/playtest-log.js`, `scripts/report.js` | Playtest log and report |

## Playtest log and report

The server writes every shot, reload and match result to `logs/playtest-YYYY-MM-DD.jsonl`. It records
only game events and aiming numbers: no camera images and no locations. After a session:

```bash
npm run report                 # latest log
npm run report -- --room ABCD  # one room only
```

The report shows each player's shots, how many were locked on, near misses (crosshair just
outside the hit area), shots fired with no badge in view, hit distances, how they reloaded, and how
fast each phone scanned. Set `NO_LOG=1` to turn logging off.

## Tests

```bash
npm test                 # badge detection, aiming, game rules, body mode
npm run test:e2e         # two scripted players over WebSocket (server must be running)
```

## Known limits of this prototype

- **Range** is about 3–4 m with large badges, and about 6–7 m at the crosshair with
  *Long-range detection* on (☰ menu). These are estimates until the playtest range walk.
  Strong backlight, motion blur, or a badge turned away from the camera stops hits registering.
- **iPhone:** there's no vibration (Safari doesn't support it). Reloading by pointing down asks
  for motion permission when you join.
- **Same Wi-Fi only.** To play over mobile data, put the server online, or use a tunnel such as
  `cloudflared` or `ngrok` and share its https URL.
- **Body mode** has only been tested on two photos and synthetic images. Its real accuracy will come
  from the playtest log (`npm run report` has a Body mode section). Older phones may run body
  detection slowly, and the report flags that.
- Modes: free-for-all and Red vs Blue. Capture-the-flag comes later.
- Works in portrait and landscape: in landscape the controls move to the edges, the gun sits low
  and to the right, and the lobby becomes a side panel so you can still aim while it's open.

## Note on the name

"Isang Bala Ka Lang" is the title of a well-known 1983 Filipino film. Check trademark
availability before publishing under this name in the app stores.
