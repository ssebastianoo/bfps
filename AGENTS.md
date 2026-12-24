# blood-fps

A multiplayer browser shooter. The game and its server are written in [Blood](https://github.com/anomalyco/blood); the page is plain JavaScript and WebGL 2. No npm, no bundler, no JavaScript dependencies: keep it that way. `README.md` has the rules, the controls and a table of what each file does.

## Commands

```sh
./build.sh      # web/game.wasm and build/server
./serve.sh      # builds, then runs the server on 127.0.0.1:8080 (or the port in $1)
blood check
blood test      # game and server
blood lint
```

`blood` is in `~/.blood/bin`, and the version is pinned in `workspace.blood`. Blood is new: don't guess syntax or APIs. Read `blood guide` and `blood guide std`, and look things up with `blood show` and `blood map`.

Changes in `web/` other than `game.wasm` only need a page reload. Changes in `src/` or `server/` need a build and a server restart, which ends the match for everybody.

## How it fits together

- `src/` is compiled twice: natively into the server and to WebAssembly for the page. The server decides everything; the page predicts its own player with `fps_step` and corrects itself from snapshots.
- **Movement must be bit-identical in both builds.** Prediction and server share `Player.step`; keep a single code path, with a fixed step of 1/60 s. After changing it, compare the two builds.
- Shots are checked against where the others were on the shooter's screen: the server keeps a short history and rewinds. Anything that changes the body's size or place has to be in that history.
- One server thread owns the match and all sockets. Nothing in it may block, and a slow client may only fill its own outbox.

## Things that must change together

- **Player record** (19 floats): `src/player.blood`, `server/snapshot.blood`, `web/net.js`, and the copies of `PLAYERS` and `PLAYER_FLOATS` in `web/render.js`.
- **Wire format:** described at the top of `web/net.js`; written in `server/snapshot.blood` and read in `server/input.blood`.
- **`VERSION`:** in `web/net.js` and `server/server.blood`. Raise both whenever an old page would no longer work with the new server or the new files, such as after a wire format change; browsers keep old scripts for hours. A page of another version clears its cached files and reloads.
- **Key bits:** `src/player.blood` and `KEYS` in `web/main.js`. They travel as a `u16`; nine bits are taken.
- **Rules or controls:** also the menu in `web/index.html` and `README.md`.

## Rules

- Clients are hostile. Validate and limit everything they send, and never log chat.
- Names and chat reach the page only through `textContent`.
- Keep the server on 127.0.0.1 and the check that `Origin` matches `Host`. A proxy in front does the sharing.
- The page is also served over plain http: no APIs that need a secure context.
- Views into WebAssembly memory go stale when it grows: make a new one each time.
- Add tests in `src/game_tests.blood` or `server/server_tests.blood` for new rules.

## Style

- Look: `#0a0a0a` background, thin grey edges, white lowercase monospace, Anton only for the title. Red `#dc1f3a` is for blood, shots and the title.
- Text on the page is short, lowercase and plain.
- Small, direct code. Comments say why, not what. No options nobody asked for.
