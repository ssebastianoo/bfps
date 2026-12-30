<img src="assets/banner.svg" width="100%" alt="blood fps: a free-for-all in the dark, for up to 50 players. five hits kill. burst a drop to heal.">

a multiplayer shooter in the browser. the game and its server are written in [Blood](https://github.com/anomalyco/blood).<br>
the **same code** runs natively on the server and as WebAssembly in the page, so your own moves are instant and the server still decides who dies.<br>
no engine. no npm packages. no build step for the page.

<img src="assets/arena.png" width="100%" alt="The arena: near-black blocks with thin grey edges, pale figures with name tags, and red blood drops.">

## run it

you need the Blood toolchain, plus LLVM and LLD for WebAssembly (`brew install llvm lld` on macOS).

```sh
./serve.sh      # builds, then runs the game at http://localhost:8080
blood test      # game and server tests
```

already built? `build/server [port] [--host [address]]` runs the server alone.

## bring friends

the server only listens on this machine. `--host` lets others in:

```sh
./serve.sh --host                  # on every network this machine is in
./serve.sh --host 100.x.y.z        # on this address only, such as your Tailscale IP
```

they open `http://<that address>:8080`.

or leave the server as it is and share it with your [Tailscale](https://tailscale.com) network:

```sh
tailscale serve --bg --tcp=80 tcp://127.0.0.1:8080
```

they open `http://<this machine's Tailscale IP>`. `tailscale ip -4` shows it. to stop sharing:

```sh
tailscale serve --tcp=80 off
```

### on the internet

put Cloudflare and a proxy such as Caddy in front, with the proxy on the same machine as the server:

```
bfps.example {
    reverse_proxy 127.0.0.1:8080
}
```

bans go by the `CF-Connecting-IP` header, which Cloudflare sets and Caddy passes on. let only Cloudflare reach the proxy, through a tunnel or [authenticated origin pulls](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/): anybody else could write any address in it. without the header, cheaters are removed but can come back. `./unban.sh name` lets one back in, by the name in the server's log; restarting the server lifts all bans.

## rules

- **aim high.** you have 100 health. a hit takes 35 from the head, 20 from the body and 5 from the legs.
- **get close.** past 25 metres shots lose strength, down to a quarter at 75.
- **20 bullets**, then you reload. it takes a second and a half, and shooting with an empty magazine starts it too.
- **drops heal.** three hits burst a red drop and give you 30 health. they do not count for the score.
- **kills heal too**, by 10.
- **snipers lie around.** walk over one to take it. it lasts a minute: five rounds, one a second. a head shot kills, the body takes 75, one shot bursts a drop, and aiming zooms in further.
- **mind the train.** it crosses the arena about once a minute, horn first, in turn on two tracks: from west to east in front of the house, and from north to south beside it. it kills whoever is in its way, but the wagons are empty: jump in through a side door and ride. shoot the glowing button at the front of the first wagon and the train goes twice as fast. keep hitting it, or it slows down after a second. stay aboard at the edge and it brings you back in on the other track; get off out there and you die. almost everywhere.
- **three seconds** after dying you are back, away from the others. for the first two seconds shots pass through you, and others see you half see-through.
- **blocks stop shots.** crouching makes you smaller, and slow.
- **the menu does not pause.** you can still be shot.
- **aim yourself.** the server removes players whose aim looks automated, and keeps their address out for a day.

## controls

| | |
|---|---|
| **w a s d** | move |
| **mouse** | look |
| **click** | shoot, or hold |
| **right click** | aim, hold. you see further, but cannot sprint |
| **r** | reload |
| **space** | jump. stairs need none |
| **shift** | sprint |
| **c, ctrl** | crouch, hold |
| **enter, t** | chat |
| **tab** | scores, hold |
| **m** | mute |
| **esc** | menu |

on Windows and Linux, ctrl+w closes the tab. crouch with c.

esc opens the menu: resume, scores, settings and controls. settings has volume, mute, look sensitivity, field of view, fisheye, hud size and graphics: low, medium or high. the field of view is in degrees across a 16:9 screen, and does not change what you see down the sights. fisheye fits more in at the edges. hud size is also for the buttons on phones, and stops growing before things overlap. this browser keeps them.

### on phones and tablets

| | |
|---|---|
| **left thumb** | move. push far forward to sprint |
| **right thumb** | drag to look |
| **fire** | shoot, or hold. drag from it to look |
| **aim, crouch** | tap on, tap off |
| **jump, reload** | tap |
| **chat, menu** | tap |
| **scores** | tap on, tap off |

mute is in the menu's settings. hold the phone sideways to see more.

### as an app

the game can be installed, and then opens in its own window without the browser's bars. it still needs a connection.

- **iPhone and iPad:** share, then add to home screen.
- **Android:** browser menu, then install or add to home screen.
- **Chrome and Edge on a computer:** the install button in the address bar.

this needs https, or localhost.

## inside

| | |
|---|---|
| `src/arena.blood` | arena layout and geometry |
| `src/player.blood` | movement, collision and camera |
| `src/weapon.blood` | shooting, reloading, what a shot hits and how hard |
| `src/targets.blood` | floating drops |
| `src/train.blood` | the train: when it comes, its wagons, whom it carries and whom it hits |
| `src/plane.blood` | what is out there, and how it flies |
| `src/match.blood` | the match: players, damage, respawning, scores |
| `src/exports.blood` | functions the page calls |
| `src/game_tests.blood` | tests |
| `server/main.blood` | the program: sockets and the 60 Hz loop |
| `server/server.blood` | joining, chat, and what everybody is told |
| `server/conn.blood` | HTTP and WebSocket connections |
| `server/input.blood` | input queue and speed limit |
| `server/watch.blood` | spotting aimbots and triggerbots |
| `server/bans.blood` | keeping them out by address |
| `server/snapshot.blood` | the binary snapshots |
| `server/text.blood` | cleaning names and chat |
| `server/files.blood` | files and the origin check |
| `server/server_tests.blood` | tests |
| `web/index.html`, `web/style.css` | page, menu and HUD layout |
| `web/main.js` | loading, joining, input and frame loop |
| `web/touch.js` | stick, buttons and looking around on touch screens |
| `web/net.js` | connection, prediction and interpolation |
| `web/render.js` | WebGL 2 renderer and effects |
| `web/hud.js` | health, bullets, sniper time and scope, scores, kill feed, chat and name tags |
| `web/menu.js` | the menu's pages: home, scores, settings and controls |
| `web/settings.js` | the settings page: volume, sensitivity, field of view, fisheye, hud size and graphics |
| `web/minimap.js` | the minimap: blocks, drops and snipers around you, without the other players |
| `web/audio.js` | synthesized sounds |
| `web/favicon.png` | the tab icon: a drop drawn by `web/render.js`, with a glow added |
| `web/manifest.webmanifest`, `web/icon-*.png` | what browsers need to install the game as an app |
| `web/social.jpg` | the picture in link previews, made from `assets/social.png` |
| `web/fonts/` | Anton, under the SIL Open Font License |

---

design inspired by [blood-lang.org](https://blood-lang.org).
