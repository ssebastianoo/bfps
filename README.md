<img src="assets/icon.svg" width="64" height="64" alt="">

# blood-fps

A multiplayer first-person shooter in the browser: a free-for-all in a dark open arena, for up to 50 players. The game is written in [Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly. A small [Bun](https://bun.sh) server runs the match with it, and the page uses the same code to predict your own moves; plain JavaScript handles input, sound and WebGL 2.

## Run

You need Bun and the Blood toolchain, plus LLVM and LLD for the WebAssembly target (`brew install llvm lld` on macOS).

```sh
./serve.sh      # builds, then runs the game at http://localhost:8080
blood test      # game logic tests
```

If `web/game.wasm` is already built, `bun server/server.js [port]` runs the server alone.

## Play with others

The server only listens on this machine. To share it with your [Tailscale](https://tailscale.com) network:

```sh
tailscale serve --bg --tcp=80 tcp://127.0.0.1:8080
```

Others on the tailnet then open `http://<this machine's Tailscale IP>`; `tailscale ip -4` shows it. To stop sharing:

```sh
tailscale serve --tcp=80 off
```

## Rules

You have 100 health and a hit takes 10, so ten hits kill. Bursting one of the floating red drops takes three hits and gives you 25 health; drops do not count for the score. You respawn 3 seconds after dying, somewhere away from the others. Blocks stop shots, and crouching makes you a smaller target but slow.

WASD to move, mouse to look, click to shoot (hold to keep firing), Space to jump, Shift to sprint, hold C or Ctrl to crouch, Enter or T to chat, hold Tab for the scores, M to mute, Esc for the menu. The menu does not pause the game: you can still be shot.

## Layout

| Path | Contents |
|---|---|
| `src/arena.blood` | Arena layout and geometry |
| `src/player.blood` | Movement, collision and camera |
| `src/weapon.blood` | Shooting and what a shot hits |
| `src/targets.blood` | Floating drops |
| `src/match.blood` | The match: players, damage, respawning, scores |
| `src/exports.blood` | Functions the server and the page call |
| `src/game_tests.blood` | Tests |
| `server/server.js` | Serves the page and runs the match |
| `web/index.html`, `web/style.css` | Page, menu and HUD layout |
| `web/main.js` | Loading, joining, input and frame loop |
| `web/net.js` | Connection, prediction and interpolation |
| `web/render.js` | WebGL 2 renderer and effects |
| `web/hud.js` | Health, scores, kill feed, chat and name tags |
| `web/audio.js` | Synthesized sounds |
| `web/fonts/` | Anton, under the SIL Open Font License |

Created in [T3 Code](https://t3.codes).
