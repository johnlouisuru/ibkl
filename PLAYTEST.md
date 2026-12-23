# Playtest #1 — host guide

**Goal:** find out whether the game is fun, and whether hits register when players think they should.
**Players:** you + 2–4 friends · **Time:** about 60 minutes · **Each player needs:** a phone with a
working camera, charged above 70%.

---

## 1. Before the day (15 min)

**Print**
- `print/badges-1-to-6-large.pdf`: pages 1–2 are badge #1 (front + back), pages 3–4 are #2, and so on.
  Print only the pages for the number of players you have.
- Print at **100% / actual size** on **matte paper**. Turn off "fit to page".
- Bring tape, or safety pins and a clipboard backing so the badge stays flat.

**Pick a place**
- Your garden, a covered court, a hall, or an empty function room. Plan for **3–6 m** shooting
  distances, with things to hide behind.
- Avoid: roads, public parks with strangers, and players facing directly into the sun.

**Test the network at that place**
- Easiest: everyone joins the **same Wi-Fi** as this laptop.
- No Wi-Fi there? Turn on your phone's **hotspot**, connect the laptop *and* everyone else's
  phones to it, then **restart the server** (`npm start`). It prints a new address for the new network.
- If phones can't open the address on a hotspot, the hotspot probably blocks devices from seeing
  each other. Try another phone as the hotspot, or a pocket router.

**Do a two-phone test at home first.** One full match with just two phones catches setup
problems before your friends are waiting.

## 2. On the day: setup (10 min)

1. Laptop: `npm start`, plugged in or fully charged. Keep it in the shade.
2. Hand out badges: chest (front) and back. Each player remembers their number.
3. Everyone opens the **https address** the server printed. Tap through the certificate warning
   once. Enter the same room code and their badge number.
4. **iPhone players:** tap **Allow** when asked about motion. That's what makes point-down reload work.
5. Write down each phone's **battery %** (see sheet below).

## 3. Warm-up drills in the lobby (10 min, no damage)

**Range walk:** one player stands still facing the group. Each shooter starts at 1 m, aims at the
badge, and walks backwards until the red outline stops appearing. Note the distance. Repeat
with **Long-range detection** on (☰ menu).

**Angle check:** the target slowly turns sideways. At what angle does the lock drop?

**Moving target:** the target walks across slowly, then jogs. Can shooters keep the lock?

**Reload practice:** everyone empties a magazine and reloads by pointing the phone at the ground.

## 4. Matches (4 × 5 min)

| Round | Setup | What you're testing |
|---|---|---|
| 1 | **Badges** mode, default settings | First impressions, controls, hit feel |
| 2 | Badges, everyone turns on **Long-range** | Range vs. battery and phone heat |
| 3 | **Body** mode (see below), badges still on | Does hitting the whole body feel better? Headshots? |
| 4 | Body mode, **badges off**, Red vs Blue in **red and blue tops** | Team by shirt colour, outfit recognition within a team |

**Before round 3, set up Body mode (5 min)**
- Ask everyone to wear a **different coloured top**: red, blue, green, yellow… Avoid two people in
  black or white.
- The host taps **🧍 Body** in the lobby. Phones load body detection (a few seconds).
- Each player taps **Scan** next to another player's name, stands 2–4 m away with that player's
  whole body on screen, and holds still for 2 seconds while the player slowly turns around.
  Check everyone shows **✓ scanned**.
- Practise in the lobby: aim at each person and check the right name appears above their head.
  "?" or **UNIDENTIFIED** means rescan them, here, in this light.

**Before round 4:** one team wears red tops, the other blue (bright or dark both work; avoid
prints and logos covering most of the shirt). Put everyone in the lobby team matching their top.
Scan each other again if a team has 2+ players. Aim at each person in the lobby: teammates
should show **ALLY**, opponents their name (or "RED ?" / "BLUE ?" if a teammate still needs a scan).
Try one round with phones held sideways (landscape).

**Body mode things to watch:** wrong names above heads (most serious: note it right away),
"UNIDENTIFIED" while aiming at a scanned player, phones getting hot faster than in Badges mode.

**Watch for, and note the time:**
- "I hit him and it didn't count!" Shout-outs like this are the most valuable data.
- People staring at the screen instead of looking where they're going (safety).
- Anyone struggling to reload, or not knowing how.
- Phones getting hot, or the app pausing when the screen locks.

## 5. Debrief (10 min)

On the laptop: **`npm run report`**. It shows each player's shots, lock rate, near misses,
how far hits happened, how they reloaded, and how fast each phone scanned. Show it to the group
and ask the questions on the sheet. Then send me the report output and your notes.

**Safety rules to read out before round 1**
- Stay inside the agreed area. No running near steps, water, roads, or strangers.
- Look up before you move. The phone is for aiming, not for walking.
- Stop immediately when anyone shouts "**Time out!**".
- No pointing phones at people who aren't playing.

---

## Notes sheet (print this page)

**Date / place / light:** ______________________________________________

| Player | Badge # | Phone model | Battery start | Battery end | Phone got hot? (Y/N) |
|---|---|---|---|---|---|
| | | | | | |
| | | | | | |
| | | | | | |
| | | | | | |
| | | | | | |

**Range walk:** max lock distance normal ______ m · long-range ______ m · angle limit ______°
**Body mode range walk:** max distance the name stays on ______ m · wrong names seen? Y / N

**"Didn't count" moments (time · who · what happened):**

____________________________________________________________________________

____________________________________________________________________________

____________________________________________________________________________

**Questions for the group** (a quick show of hands or a 1–5 score is enough)

1. Did hits feel fair? (1 = never, 5 = always) ______
2. Times you were *sure* you hit but it didn't count: when and where? ______________________
2b. Badges or Body: which felt better, and which felt fairer? ______________________
3. Pointing down to reload: natural, or awkward? ______________________
4. Favourite and least favourite gun, and why? ______________________
5. Was the screen easy to read while moving? What did you never look at? ______________________
6. Did you ever feel unsafe or lose track of your surroundings? ______________________
7. Would you play again next week? What one thing would make it more fun? ______________________
