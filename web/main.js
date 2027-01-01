// Browser host: loading, joining, input and the frame loop. The rules of the game are in src/*.blood.

import { createAudio } from './audio.js'
import { createHud } from './hud.js'
import { createMatchMenu } from './match.js'
import { menuKey, menuPage, resetMenu } from './menu.js'
import { createMinimap } from './minimap.js'
import { createSession, SPAWN, VERSION_MISMATCH } from './net.js'
import { BOLT_CLOSED, BOLT_OPEN, boltJolt, boltProgress, createLens, createRenderer, fovZoom } from './render.js'
import { createSettings } from './settings.js'
import { createTouch } from './touch.js'

const KEYS = {
  KeyW: 1, ArrowUp: 1,
  KeyS: 2, ArrowDown: 2,
  KeyA: 4, ArrowLeft: 4,
  KeyD: 8, ArrowRight: 8,
  Space: 16,
  ShiftLeft: 32, ShiftRight: 32,
  KeyR: 256,
  KeyC: 128, ControlLeft: 128, ControlRight: 128,
}
const FIRE = 64
const SPRINT = 32
const RADIANS_PER_PIXEL = 0.0022
const TOUCH_RADIANS_PER_PIXEL = 0.005 // a thumb has less room than a mouse
const AIM_ZOOM = 1.7
const SCOPE_ZOOM = 4 // aiming with a sniper
const AIM_SPEED = 18
const ESC_MS = 150
const DRY_MS = 150 // the least time between two dry clicks
const DRY_MARGIN = 0.05 // seconds of waiting left under which a press may still fire, so it gets no dry click
const IS_MAC = /Mac/.test(navigator.platform)
const CHAT_KEYS = ['Enter', 'NumpadEnter', 'KeyT']
const NAME_KEY = 'blood-fps-name'
const RENEWED_KEY = 'blood-fps-renewed'
const RENEW_MS = 2000 // long enough to read why
/** The server's reasons after which the code of a private match gets nobody in any more. */
const CODE_IS_DEAD = ['no such match', 'the host removed you']
/** Inputs where M is a letter. */
const TEXT_INPUT = 'input:not([type="range"], [type="checkbox"], [type="radio"])'

const canvas = document.getElementById('view')
const menu = document.getElementById('menu')
const lead = document.getElementById('lead')
const form = document.getElementById('join')
const nameField = document.getElementById('name-field')
const nameInput = document.getElementById('name')
const play = document.getElementById('play')
const paused = document.getElementById('paused')
const scoresItem = document.querySelector('[data-open="scores"]')
const errorText = document.getElementById('error')
const messageInput = document.getElementById('message')

// Without pointer lock there is no playing with a mouse.
let touch
function setTouch(value) {
  touch = value || !canvas.requestPointerLock
  document.body.classList.toggle('touch', touch)
}
setTouch(matchMedia('(pointer: coarse)').matches)

async function loadGame() {
  const response = await fetch('game.wasm')
  if (!response.ok) throw Error('game.wasm is missing: run ./build.sh')
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {})
  const game = instance.exports
  game.__wasm_call_ctors?.()
  return game
}

function alloc(game, bytes) {
  const pointer = game.blood_alloc(bytes, 16) >>> 0
  if (!pointer) throw Error('out of WebAssembly memory')
  return pointer
}

/** Downloads every file of the page past the browser's cache, which gets the new ones, and reloads. */
async function renew() {
  const files = performance.getEntriesByType('resource').map(({ name }) => name)
    .filter((url) => new URL(url).origin === location.origin)
  await Promise.allSettled([
    new Promise((resolve) => setTimeout(resolve, RENEW_MS)),
    ...[location.href, ...new Set(files)].map(async (url) => (await fetch(url, { cache: 'reload' })).arrayBuffer()),
  ])
  location.reload()
}

async function start() {
  const game = await loadGame()
  // Never kept: a view goes stale if WebAssembly memory grows.
  const floats = (pointer, length) => new Float32Array(game.memory.buffer, pointer, length)

  // The arena never changes, so the renderer gets its vertices once.
  const arenaFloats = game.fps_arena_floats()
  const arena = alloc(game, arenaFloats * 4)
  const vertexCount = game.fps_arena_mesh(arena, arenaFloats)
  const vertices = floats(arena, arenaFloats).slice()
  const trainFloats = game.fps_train_floats()
  const trainAt = alloc(game, trainFloats * 4)
  game.fps_train_parts(trainAt, trainFloats)
  const trainParts = floats(trainAt, trainFloats).slice()
  game.blood_free(trainAt, trainFloats * 4)
  let renderer = createRenderer(canvas, vertices, vertexCount, trainParts)
  game.blood_free(arena, arenaFloats * 4)

  const camera = alloc(game, 16 * 4)
  const session = createSession(game)
  const hud = createHud(game.fps_clear, createMinimap(document.getElementById('map'), vertices, vertexCount))
  const audio = createAudio()
  const { settings, toggleMuted } = createSettings(({ volume, muted, hudSize }) => {
    audio.setVolume(volume / 100)
    audio.setMuted(muted)
    hud.setMuted(muted)
    hud.setSize(hudSize / 100)
  })
  const controls = createTouch({
    look: (dx, dy) => turn(dx, dy, TOUCH_RADIANS_PER_PIXEL),
    menu: openMenu,
    chat: () => chatting ? closeChat() : openChat(),
    scores: hud.showBoard,
    scale: hud.scale,
  })
  const matchMenu = createMatchMenu({
    play: enter,
    setRules: session.setRules,
    kick: session.kick,
    setTeam: session.setTeam,
    leave() {
      session.leave()
      left = false
      goHome('')
    },
  })

  let joining = false
  let joined = false
  let left = false // lost the connection since joining
  let refused = false // the browser did not capture the mouse
  let touchPlaying = false // in touch mode, where nothing is captured
  const held = new Set()
  let firing = false
  let aiming = false
  let aim = 0 // 0 from the hip to 1 down the sights
  let clicked = false // since the last update, so a click shorter than a frame still fires
  let chatting = false
  let returning = false // from the chat, until the mouse is captured again
  let returned = -Infinity // when it last was
  let alive = false
  let health = 0
  let reloading = false
  let sniper = false // holding one
  let scoped = 0 // eases towards sniper, so the zoom and the look speed never jump
  let pulling = false // the trigger, last frame
  let lastDry = -Infinity
  let wait = 0 // the sniper's seconds until it can fire, last frame
  let bolt = 1 // boltProgress, last frame
  // From the hip the field of view is the player's own, down the sights it is everybody's.
  function zoom() {
    const hip = fovZoom(settings.fov)
    return hip + (AIM_ZOOM + (SCOPE_ZOOM - AIM_ZOOM) * scoped - hip) * aim
  }
  const isCaptured = () => document.pointerLockElement === canvas
  // The chat lets go of the mouse, but the game stays on screen.
  const isPlaying = () => joined && (chatting || returning || touchPlaying || isCaptured())

  function release() {
    held.clear()
    firing = false
    aiming = false
    clicked = false
    controls.release()
    if (isPlaying()) hud.showBoard(false)
  }

  function showChat(visible) {
    release()
    chatting = visible
    hud.showChat(visible)
  }

  function labelPlay() {
    const press = touch ? 'tap' : 'click'
    if (joining) play.textContent = 'joining'
    else if (!joined) play.textContent = left ? `${press} to rejoin` : `${press} to join`
    else play.textContent = refused ? `${press} to play` : 'resume'
  }

  function refresh() {
    showChat(false)
    const playing = isPlaying()
    // Each time it opens, the menu starts on its first page.
    if (playing || !joined) resetMenu()
    hud.show(playing, joined)
    menu.hidden = playing
    menu.classList.toggle('joined', joined)
    lead.hidden = joined
    paused.hidden = !joined
    scoresItem.hidden = !joined
    nameField.hidden = joined
    nameInput.readOnly = joining
    play.disabled = joining
    labelPlay()
    if (joined && !playing && menuPage() === 'home') play.focus({ focusVisible: false })
  }

  function showError(message) {
    errorText.textContent = message
    errorText.hidden = !message
  }

  // Must be called straight from a click or key press, except after the chat. Browsers also refuse for about a second after Esc.
  async function capture() {
    if (touch) {
      touchPlaying = true
      refused = false
      fillScreen()
      return
    }
    try {
      await canvas.requestPointerLock()
      refused = false
    } catch {
      refused = true
    }
  }

  async function fillScreen() {
    // iPads have no lock, and they leave fullscreen on every swipe down and for the keyboard.
    if (!screen.orientation?.lock) return
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
      await screen.orientation.lock('landscape')
    } catch {
      // iPhones can do neither, and it is playable without.
    }
  }

  function letGo() {
    touchPlaying = false
    document.exitPointerLock?.()
  }

  function openMenu() {
    letGo()
    refresh()
  }

  function turn(dx, dy, speed) {
    // Slower by as much as things look bigger than from the hip, so they pass the crosshair at the same speed.
    const radians = speed * settings.sensitivity * fovZoom(settings.fov) / zoom()
    session.look(dx * radians, -dy * radians)
  }

  // Browsers always free a captured mouse on Esc, which would open the menu. So the chat frees it first,
  // and may then take it back without a click.
  function openChat() {
    returning = false
    showChat(true)
    if (!touch) document.exitPointerLock()
  }

  function closeChat() {
    showChat(false)
    if (touch) messageInput.blur() // puts the keyboard away
    else returning = true
  }

  // If the browser refuses, the game goes on and the next click or key tries again.
  async function takeBack() {
    if (!returning) return
    await capture()
    if (chatting) document.exitPointerLock()
  }

  async function join() {
    const name = nameInput.value.trim()
    if (!name) {
      resetMenu() // where the name is
      showError('type a name first')
      nameInput.focus()
      return
    }
    joining = true
    const { match, rules } = matchMenu.choice()
    if (touch) document.activeElement?.blur() // puts the keyboard away
    showError('')
    refresh()
    const captured = capture()
    try {
      await session.join(name, match, rules)
      joined = true
      left = false
      localStorage.setItem(NAME_KEY, name)
      sessionStorage.removeItem(RENEWED_KEY)
    } catch (error) {
      const mismatch = error.message === VERSION_MISMATCH
      // Only once in a row: if that did not help, the server is the old one.
      if (mismatch && !sessionStorage.getItem(RENEWED_KEY)) {
        showError('version mismatch: getting the new version')
        sessionStorage.setItem(RENEWED_KEY, '1')
        localStorage.setItem(NAME_KEY, name)
        // A code that was typed in would be lost with the page.
        if (!['ffa', 'teams', 'new'].includes(match)) history.replaceState(null, '', `#${match}`)
        await captured
        letGo()
        return renew()
      }
      sessionStorage.removeItem(RENEWED_KEY)
      if (CODE_IS_DEAD.includes(error.message)) {
        left = false
        matchMenu.forget()
      }
      showError(mismatch ? 'version mismatch: the server needs an update' : error.message)
    }
    await captured
    joining = false
    if (!joined) letGo()
    refresh()
    if (!joined && !touch) nameInput.focus()
  }

  /** What the play button does. Must be called straight from a click or key press, for the mouse. */
  async function enter() {
    if (joining) return
    audio.start()
    if (!joined) return join()
    await capture()
    refresh()
  }

  /** Out of the match, back to where one joins. */
  function goHome(message) {
    joined = false
    returning = false
    matchMenu.setMatch(null)
    showError(message)
    letGo()
    refresh()
    if (!touch) nameInput.focus()
  }

  session.onMatch = matchMenu.setMatch
  session.onRoster = (list) => {
    hud.setRoster(list)
    matchMenu.setRoster(list)
  }
  session.onChat = (message) => {
    hud.addMessage(message)
    if (message.self) audio.messageSent()
    else audio.messageReceived()
  }
  session.onLeave = (message) => {
    left = !CODE_IS_DEAD.includes(message)
    goHome(message)
    if (!left) matchMenu.forget()
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    enter()
  })
  // The mode moves things in the menu, so it waits for the click, or that would miss its button.
  let fingers = touch
  document.addEventListener('click', () => {
    if (menu.hidden || joining) return
    setTouch(fingers)
    if (!form.hidden) labelPlay()
  }, true)
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden) fingers = event.pointerType !== 'mouse'
    else if (touch && chatting && !event.target.closest('#message, [data-touch="chat"]')) {
      messageInput.blur() // back to the game, which closes the chat
    }
  }, true)
  // Before joining, the whole first page is the button, except where there is text to select. Not for fingers, which scroll it.
  let pressed
  menu.addEventListener('mousedown', (event) => { pressed = event.target })
  menu.addEventListener('click', (event) => {
    if (touch || form.hidden || joined || menuPage() !== 'home') return
    if ([pressed, event.target].some((target) => target?.closest('label, button, a, nav, #error'))) return
    if (joined || nameInput.value.trim()) form.requestSubmit()
    else nameInput.focus()
  })

  document.addEventListener('pointerlockchange', () => {
    if (isCaptured()) refused = false
    // Back from the chat nothing changes on screen, and keys stay held.
    if (isCaptured() && returning) {
      returning = false
      returned = performance.now()
    } else if (!isCaptured() && !chatting && performance.now() - returned < 2 * ESC_MS) {
      returning = true // still the Esc that closed the chat
    } else if (!chatting) refresh()
  })
  document.addEventListener('mousemove', (event) => {
    if (!isCaptured()) return
    turn(event.movementX, event.movementY, RADIANS_PER_PIXEL)
  })
  document.addEventListener('mousedown', (event) => {
    if (touch) { // browsers make these up from taps
      if (chatting && event.target !== messageInput) event.preventDefault()
      return
    }
    if (returning) takeBack()
    if (chatting) event.preventDefault() // keeps the focus in the input
    else if (!isPlaying()) return
    // On macOS, Ctrl and a click can arrive as a right click.
    else if (event.button === 0 || (event.button === 2 && event.ctrlKey && IS_MAC)) firing = clicked = true
    else if (event.button === 2) aiming = true
  })
  document.addEventListener('mouseup', (event) => {
    if (event.button === 0 || !event.buttons) firing = false
    if (event.button === 2 || !event.buttons) aiming = false
  })
  document.addEventListener('contextmenu', (event) => {
    if (isPlaying()) event.preventDefault()
  })
  messageInput.addEventListener('input', (event) => audio.type(event.inputType.startsWith('delete')))
  messageInput.addEventListener('blur', () => {
    if (touch && chatting) closeChat()
  })
  function onChatKey(event) {
    // Holding the key that opened the chat must not type it.
    const opening = event.repeat && !messageInput.value && CHAT_KEYS.includes(event.code)
    // On-screen keyboards may still be composing the last word when they send; 229 is a key the keyboard keeps.
    const composing = touch ? event.keyCode === 229 : event.isComposing
    const sending = event.key === 'Enter' && !composing
    if (sending && !event.repeat) {
      const text = messageInput.value.trim()
      if (text) session.chat(text)
      closeChat()
      takeBack()
    } else if (event.key === 'Escape') {
      closeChat() // the mouse comes back after keyup
    } else if (!opening && !sending && event.key !== 'Tab') {
      return
    }
    event.preventDefault()
  }

  document.addEventListener('keydown', (event) => {
    if (chatting) return onChatKey(event)
    if (event.metaKey) return
    if (!isPlaying() && menuKey(event)) return event.preventDefault()
    if (!isPlaying() && event.target.matches(TEXT_INPUT)) return
    if (event.code === 'KeyM' && !event.repeat) toggleMuted()
    if (!isPlaying()) return
    if (touch && event.code === 'Escape') return openMenu()
    if (returning && !event.repeat) {
      if (event.code === 'Escape') {
        returning = false
        refresh()
        return
      }
      if (!CHAT_KEYS.includes(event.code)) takeBack()
    }
    if (CHAT_KEYS.includes(event.code)) {
      if (!event.repeat) openChat()
    } else if (event.code === 'Tab') hud.showBoard(true)
    else if (event.code in KEYS) held.add(event.code)
    else return
    event.preventDefault()
  })
  document.addEventListener('keyup', (event) => {
    // macOS sends no keyup for keys released while Cmd is down.
    if (event.key === 'Meta') release()
    // Chrome frees a captured mouse when Esc is let go, too, and only after the page got this event.
    if (event.code === 'Escape' && returning) setTimeout(takeBack, ESC_MS)
    if (event.code === 'Tab' && isPlaying()) hud.showBoard(false)
    held.delete(event.code)
  })
  window.addEventListener('blur', release)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) release()
    else audio.resume()
  })
  // iOS may only give the sound back after a touch.
  for (const type of ['pointerup', 'touchend']) document.addEventListener(type, audio.resume, true)

  // Phones take the graphics away from pages in the background.
  canvas.addEventListener('webglcontextlost', (event) => event.preventDefault())
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      renderer = createRenderer(canvas, vertices, vertexCount, trainParts)
    } catch (error) {
      // Lost once more on the way: there will be another event.
      if (!canvas.getContext('webgl2').isContextLost()) stop(error)
    }
  })

  function fitKeyboard() {
    const covered = canvas.clientHeight - visualViewport.offsetTop - visualViewport.height
    document.documentElement.style.setProperty('--keyboard', `${Math.max(0, Math.round(covered))}px`)
    // iOS scrolls the page to show the input, and the game with it.
    if (touch && isPlaying()) window.scrollTo(0, 0)
  }
  if (window.visualViewport) {
    for (const type of ['resize', 'scroll']) visualViewport.addEventListener(type, fitKeyboard)
  }

  // Crouching with Ctrl and walking with W is also "close tab" on Windows and Linux: ask first.
  window.addEventListener('beforeunload', (event) => {
    if (isPlaying() && (held.has('ControlLeft') || held.has('ControlRight'))) event.preventDefault()
  })

  function update(seconds) {
    const thumbs = controls.read()
    const sighting = aiming || thumbs.aim
    const pull = firing || clicked || thumbs.fire
    let keys = pull ? FIRE : 0
    // A press the sniper cannot answer yet still clicks, so it is plain why nothing happened.
    if (pull && !pulling && sniper && wait > DRY_MARGIN && performance.now() - lastDry > DRY_MS) {
      lastDry = performance.now()
      audio.dryFire()
      hud.onDryFire()
    }
    pulling = pull
    for (const code of [...held, ...thumbs.codes]) keys |= KEYS[code]
    if (sighting) keys &= ~SPRINT
    clicked = false
    const frame = session.update(keys, seconds)
    const { view, players, targets, slot, events } = frame

    // A new match or team also respawns the living.
    const reborn = events.some((event) => event[0] === SPAWN && event[9] === slot)
    // Nobody should come back still crouched or aiming.
    if (alive && (view[10] !== 1 || reborn)) controls.stand()
    alive = view[10] === 1
    if (health > 0 && view[9] > health && !reborn) {
      hud.onHeal()
      audio.heal()
    }
    health = view[9]
    const reloads = view[10] === 1 && view[14] > 0
    if (reloads !== reloading && view[10] === 1 && !reborn) audio.reload(reloads)
    reloading = reloads
    if (view[10] !== 1 || reborn) aim = 0
    else aim += ((sighting && !reloads ? 1 : 0) - aim) * (1 - Math.exp(-AIM_SPEED * seconds))
    sniper = view[10] === 1 && view[15] > 0
    scoped += ((sniper ? 1 : 0) - scoped) * (1 - Math.exp(-AIM_SPEED * seconds))
    frame.aim = aim
    frame.zoom = zoom()
    wait = sniper ? Math.max(view[16] > 0 ? view[16] : 0, view[14]) : 0
    const progress = boltProgress(view)
    // Not when the wait ends some other way: by dying, a reload, or the sniper running out.
    if (sniper && !reloads && !reborn && progress > bolt) {
      if (bolt < BOLT_OPEN && progress >= BOLT_OPEN) audio.bolt(true)
      if (bolt < BOLT_CLOSED && progress >= BOLT_CLOSED) audio.bolt(false)
    }
    bolt = progress
    hud.setAim(aim, sniper, progress)

    // Only the picture jolts through the scope; where the shot goes is not touched.
    const [joltYaw, joltPitch] = boltJolt(progress).map((angle) => angle * aim * scoped)
    const aspect = renderer.resize(touch, settings.quality)
    const lens = settings.fisheye === 'on' ? createLens(frame.zoom, aspect) : null
    frame.lens = lens
    game.fps_camera(view[0], view[1], view[2], view[3] + joltYaw, view[4] + joltPitch, aspect, frame.zoom / (lens?.reach ?? 1), camera, 16)
    const matrix = floats(camera, 16).slice()
    for (const event of events) {
      renderer.onEvent(event, frame)
      hud.onEvent(event, slot)
      audio.onEvent(event, frame)
    }
    audio.train(frame)
    audio.plane(frame)
    audio.match(frame)
    hud.update(frame, matrix)
    renderer.draw({ camera: matrix, lens, view, players, targets, pickups: frame.pickups, plane: frame.plane, train: frame.train, rushing: frame.rushing, slot, seconds, aim, teams: frame.match?.teams })
  }

  let stopped = false
  function stop(error) {
    stopped = true
    if (touch) openMenu()
    fail(error)
  }

  let last = performance.now()
  function tick(now) {
    if (stopped) return
    try {
      update((now - last) / 1000)
    } catch (error) {
      stop(error)
      return
    }
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  nameInput.value = localStorage.getItem(NAME_KEY) ?? ''
  refresh()
  if (!touch) nameInput.focus()
}

function fail(error) {
  console.error(error)
  resetMenu() // where the error is
  form.hidden = true
  menu.hidden = false
  errorText.textContent = error.message
  errorText.hidden = false
  menu.style.cursor = 'default'
  document.exitPointerLock?.()
}

start().catch(fail)
