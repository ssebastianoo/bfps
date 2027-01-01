# blood-fps

A multiplayer browser shooter. The game and its server are written in [Blood](https://github.com/anomalyco/blood); the page is plain JavaScript and WebGL 2. No npm, no bundler, no JavaScript dependencies: keep it that way. `README.md` has the rules, the controls and a table of what each file does.

## Commands

```sh
./build.sh      # web/game.wasm, build/server and build/admin
./serve.sh      # builds, then runs the server on 127.0.0.1:8080 (or the port given); --host opens it to others
./bfps          # runs the server in the background, and its live view: see README.md
blood check
blood test      # game, server and live view
blood lint
```

`blood` is in `~/.blood/bin`, and the version is pinned in `workspace.blood`. Blood is new: don't guess syntax or APIs. Read `blood guide` and `blood guide std`, and look things up with `blood show` and `blood map`.

Changes in `web/` other than `game.wasm` only need a page reload. Changes in `src/` or `server/` need a build and a server restart, which ends the match for everybody.

## How it fits together

- `src/` is compiled twice: natively into the server and to WebAssembly for the page. The server decides everything; the page predicts its own player with `fps_step` and corrects itself from snapshots.
- **Movement must be bit-identical in both builds.** Prediction and server share `Player.step`; keep a single code path, with a fixed step of 1/60 s. After changing it, compare the two builds.
- Shots are checked against where the others were on the shooter's screen: the server keeps a short history and rewinds. Anything that changes the body's size or place has to be in that history.
- `server/watch.blood` judges aim from what the server saw itself, and removes players. It must never take a good player for a bot: when unsure, count nothing. After changing it or the input timing, play it against real aim, not only the tests.
- `server/bans.blood` bans by address, and for the `bfps` command by the page's id where the address is unknown. Never ban an address that may be a proxy: that would be everybody.
- `bfps` is a script that starts, stops, updates and builds; `admin/` is its live view, which asks the server over the Unix socket `build/control.sock`. Orders never come over TCP: behind a proxy everybody seems to be on this machine.
- `server/bots.blood` plays bots through `Match.input` like anybody. A bot has no connection: `Player.is_here` is whether a slot is taken, `conn` whether a person plays there. Only people keep a private match alive or host it, and a bot makes room when somebody joins a full match.
- One server thread owns all matches and all sockets. Nothing in it may block, and a slow client may only fill its own outbox.

## Matches

- The server runs several matches ("rooms") at once, each with its own `Match`, players and ticks. `ffa` and `teams` are public and always there; up to 16 private ones are made by players and reached by a code.
- Nothing may cross from one room to another: snapshots, rosters, chat, hosts and slots are a room's own. Only the page ids, the bans and the connections are the whole server's: an id that joins is looked for in every room.
- A code is the only key to a private match: take it from the secure random source, never from the match's `random`, and never log it.
- The host is a slot of the room, or -1 in public ones. Check on the server that a message for the host comes from the host; what somebody may not do is ignored, and only malformed messages close the connection.
- An empty private room is kept for 60 s, and stands still meanwhile. Everything that makes somebody leave has to go the same way, or the room gets no new host or never expires.
- `Match.restart` begins the next match in the same `Match`. Ticks go on, because the train, the history and the pages' clocks count in them; `started` tells the server that it happened.
- While a match is over, and for teammates without friendly fire, shots pass through: `Match.shoot` takes those bodies away as it does for spawn protection, and `guessShot` in `web/net.js` has to do the same.
- The rules are not in `Player.step`. What the page cannot predict, such as a sniper that is refilled, may not change anything it can see in the middle of a life.

## Things that must change together

- **Player record** (22 floats): `src/player.blood`, `server/snapshot.blood`, `web/net.js`, and the copies of `PLAYERS` and `PLAYER_FLOATS` in `web/render.js`.
- **Wire format:** described at the top of `web/net.js`; written in `server/snapshot.blood` and read in `server/input.blood`. Of the match itself a snapshot has 8 bytes, between the train's `Rush` and the events: whether it is over, the winner, both teams' scores and the seconds left. Who is in which team, the rules and the host come in the roster message, which has to go out whenever one of them changes.
- **Rules of a match:** `src/rules.blood` with its limits, the JSON in `server/server.blood`, `web/net.js`, and the form and texts in `web/match.js` and `web/index.html`.
- **Orders of the `bfps` command:** `server/control.blood` and `admin/screen.blood`.
- **Teams:** 0 is blue, 1 is orange, -1 is none, everywhere. Names and colours are `TEAMS` in `web/net.js`. `web/render.js` has tints of its own for the figures, which have to go with them.
- **The train's tracks and cars:** `src/train.blood`, and their copies in `web/render.js` and, for `TRACK_TURN` and `TRACK_SHIFT`, `web/net.js`. The front of the train is one number for both tracks: use `along_track` or `onTrack` to get the axis and the place on it. Its boxes the page gets from `fps_train_parts`. Where it is follows from the tick and the hits on its button (`Rush`, `fps_train`), and only the numbers in `Rush` are in the snapshots. A hit may never change where the train was before it; every step runs with the train of the tick the page showed, exactly, on both sides. Its position is rounded to 1/1024 m, and `TRAIN_START`, `TRACK_SHIFT` and the period keep its way on each track a multiple of 30 m; both matter to passengers. Between the tracks passengers are turned by 90 degrees; the page turns its own look.
- **The plane:** `src/plane.blood`, and `PLANE_AT` and `PLATFORM` in `web/render.js`, which light the hangar's platform and say when to get off. Like the sniper it is seconds in the player record, and is flown in `Player.step`. A crash is -1 there until the server kills the pilot. Speeds have to stay below 16 m/s, or they do not fit in a snapshot.
- **`STEP_HEIGHT`:** in `src/player.blood`, and its copy in `web/net.js`, which smooths the eye over stairs.
- **Spawn protection:** `SPAWN_SAFE_TICKS` in `src/match.blood`, and `SPAWN_SAFE_SECONDS` in `web/render.js`, which draws the protected see-through.
- **The field of view:** `FOV_Y` in `src/player.blood`, and `FOV` in `web/render.js`. The player's own goes to `fps_camera` as zoom. With the fisheye the matrix is that of a wider camera: whatever puts something from it on the screen has to go through `bend`.
- **HUD size:** `hud.js` sets `--hud`, and `zoom` in `web/style.css` scales with it. New parts of the HUD go in that rule. In them use `--wide` and `--high` for viewport units, and divide `env()` by `--hud`. `fit` in `hud.js` has the smallest screen each layout needs.
- **`VERSION`:** in `web/net.js` and `server/server.blood`. Raise both whenever an old page would no longer work with the new server or the new files, such as after a wire format change; browsers keep old scripts for hours. A page of another version clears its cached files and reloads.
- **Key bits:** `src/player.blood` and `KEYS` in `web/main.js`; `web/touch.js` sends the same key codes. They travel as a `u16`; nine bits are taken.
- **Rules or controls:** also the menu in `web/index.html` (`.keys` and `.gestures`) and `README.md`.
- **Touch controls:** `#touch` in `web/index.html`, whose `data-touch` names `web/touch.js` looks up. The stick gets the left 45% of the screen there and is 112 px wide; `web/style.css` relies on both.

## Touch

- `main.js` sets the class `touch` on `<body>`, and `--keyboard` on `<html>` to the height the on-screen keyboard covers. CSS goes by the class, never by a media query for the pointer.
- There is no pointer lock in touch mode. The menu and chat buttons must act inside a real click, and the chat has to focus its input in the same call, or iOS shows no keyboard.
- Check layout changes from 320x568 to tablets, in both orientations and with safe areas. Buttons are at least 44 px at the normal HUD size, inputs at least 16 px text, or iOS zooms in.

## Rules

- Clients are hostile. Validate and limit everything they send, and never log chat or the codes of private matches.
- Names and chat reach the page only through `textContent`.
- Without `--host` the server stays on 127.0.0.1. Always keep the check that `Origin` matches `Host`.
- The page is also served over plain http: no APIs that need a secure context.
- Views into WebAssembly memory go stale when it grows: make a new one each time.
- Add tests in `src/game_tests.blood` or `server/server_tests.blood` for new rules.

## Style

- Look: `#0a0a0a` background, thin grey edges, white lowercase monospace, Anton only for the title. Red `#dc1f3a` is for blood, shots and the title. Blue `#4aa3ff` and orange `#ff9a3c` are for the teams and nothing else.
- Text on the page is short, lowercase and plain.
- Small, direct code. Comments say why, not what. No options nobody asked for.
