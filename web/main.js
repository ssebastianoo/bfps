// Browser host: loading, joining, input and the frame loop. The rules of the game are in src/*.blood.

import { createAudio } from './audio.js'
import { createHud } from './hud.js'
import { createSession, VERSION_MISMATCH } from './net.js'
import { createRenderer } from './render.js'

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
const AIM_ZOOM = 1.7
const AIM_SPEED = 18
const ESC_MS = 150
const IS_MAC = /Mac/.test(navigator.platform)
const CHAT_KEYS = ['Enter', 'NumpadEnter', 'KeyT']
const NAME_KEY = 'blood-fps-name'
const RENEWED_KEY = 'blood-fps-renewed'
const RENEW_MS = 2000 // long enough to read why

const canvas = document.getElementById('view')
const menu = document.getElementById('menu')
const lead = document.getElementById('lead')
const form = document.getElementById('join')
const nameField = document.getElementById('name-field')
const nameInput = document.getElementById('name')
const play = document.getElementById('play')
const note = document.getElementById('note')
const errorText = document.getElementById('error')
const messageInput = document.getElementById('message')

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
  if (!canvas.requestPointerLock) throw Error('this game needs a mouse and a browser with pointer lock')
  const game = await loadGame()
  // Never kept: a view goes stale if WebAssembly memory grows.
  const floats = (pointer, length) => new Float32Array(game.memory.buffer, pointer, length)

  // The arena never changes, so the renderer gets its vertices once.
  const arenaFloats = game.fps_arena_floats()
  const arena = alloc(game, arenaFloats * 4)
  const vertexCount = game.fps_arena_mesh(arena, arenaFloats)
  const renderer = createRenderer(canvas, floats(arena, arenaFloats).slice(), vertexCount)
  game.blood_free(arena, arenaFloats * 4)

  const camera = alloc(game, 16 * 4)
  const session = createSession(game)
  const hud = createHud(game.fps_clear)
  const audio = createAudio()

  let joining = false
  let joined = false
  let left = false // lost the connection since joining
  let refused = false // the browser did not capture the mouse
  const held = new Set()
  let firing = false
  let aiming = false
  let aim = 0 // 0 from the hip to 1 down the sights
  let clicked = false // since the last update, so a click shorter than a frame still fires
  let chatting = false
  let returning = false // from the chat, until the mouse is captured again
  let returned = -Infinity // when it last was
  let health = 0
  let reloading = false
  const zoom = () => 1 + (AIM_ZOOM - 1) * aim
  const isCaptured = () => document.pointerLockElement === canvas
  // The chat lets go of the mouse, but the game stays on screen.
  const isPlaying = () => joined && (chatting || returning || isCaptured())

  function release() {
    held.clear()
    firing = false
    aiming = false
    clicked = false
    if (isPlaying()) hud.showBoard(false)
  }

  function showChat(visible) {
    release()
    chatting = visible
    hud.showChat(visible)
  }

  function refresh() {
    showChat(false)
    const playing = isPlaying()
    hud.show(playing, joined)
    menu.hidden = playing
    lead.hidden = joined
    nameField.hidden = joined
    nameInput.readOnly = joining
    note.hidden = !joined
    play.disabled = joining
    if (joining) play.textContent = 'joining'
    else if (!joined) play.textContent = left ? 'click to rejoin' : 'click to join'
    else play.textContent = refused ? 'click to play' : 'back to the game'
    if (joined && !playing) play.focus({ focusVisible: false })
  }

  function showError(message) {
    errorText.textContent = message
    errorText.hidden = !message
  }

  // Must be called straight from a click or key press, except after the chat. Browsers also refuse for about a second after Esc.
  async function capture() {
    try {
      await canvas.requestPointerLock()
      refused = false
    } catch {
      refused = true
    }
  }

  // Browsers always free a captured mouse on Esc, which would open the menu. So the chat frees it first,
  // and may then take it back without a click.
  function openChat() {
    returning = false
    showChat(true)
    document.exitPointerLock()
  }

  function closeChat() {
    showChat(false)
    returning = true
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
      showError('type a name first')
      nameInput.focus()
      return
    }
    joining = true
    showError('')
    refresh()
    const captured = capture()
    try {
      await session.join(name)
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
        await captured
        document.exitPointerLock()
        return renew()
      }
      sessionStorage.removeItem(RENEWED_KEY)
      showError(mismatch ? 'version mismatch: the server needs an update' : error.message)
    }
    await captured
    joining = false
    if (!joined) document.exitPointerLock()
    refresh()
    if (!joined) nameInput.focus()
  }

  session.onRoster = hud.setRoster
  session.onChat = (message) => {
    hud.addMessage(message)
    if (message.self) audio.messageSent()
    else audio.messageReceived()
  }
  session.onLeave = (message) => {
    joined = false
    returning = false
    left = true
    showError(message)
    document.exitPointerLock()
    refresh()
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (joining) return
    audio.start()
    if (!joined) return join()
    await capture()
    refresh()
  })
  // The whole menu is the button, except where there is text to select.
  let pressed
  menu.addEventListener('mousedown', (event) => { pressed = event.target })
  menu.addEventListener('click', (event) => {
    if (form.hidden || [pressed, event.target].some((target) => target?.closest('label, button, a, #error'))) return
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
    // Slower by as much as things look bigger, so they pass the crosshair at the same speed.
    const turn = RADIANS_PER_PIXEL / zoom()
    session.look(event.movementX * turn, -event.movementY * turn)
  })
  document.addEventListener('mousedown', (event) => {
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
  function onChatKey(event) {
    // Holding the key that opened the chat must not type it.
    const opening = event.repeat && !messageInput.value && CHAT_KEYS.includes(event.code)
    const sending = event.key === 'Enter' && !event.isComposing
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
    if (event.metaKey || (!isPlaying() && event.target === nameInput)) return
    if (event.code === 'KeyM' && !event.repeat) hud.setMuted(audio.toggleMuted())
    if (!isPlaying()) return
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
  // Crouching with Ctrl and walking with W is also "close tab" on Windows and Linux: ask first.
  window.addEventListener('beforeunload', (event) => {
    if (isPlaying() && (held.has('ControlLeft') || held.has('ControlRight'))) event.preventDefault()
  })

  function update(seconds) {
    let keys = firing || clicked ? FIRE : 0
    for (const code of held) keys |= KEYS[code]
    if (aiming) keys &= ~SPRINT
    clicked = false
    const frame = session.update(keys, seconds)
    const { view, players, targets, slot, events } = frame

    if (health > 0 && view[9] > health) {
      hud.onHeal()
      audio.heal()
    }
    health = view[9]
    const reloads = view[10] === 1 && view[14] > 0
    if (reloads !== reloading && view[10] === 1) audio.reload(reloads)
    reloading = reloads
    if (view[10] !== 1) aim = 0
    else aim += ((aiming && !reloads ? 1 : 0) - aim) * (1 - Math.exp(-AIM_SPEED * seconds))
    frame.aim = aim
    frame.zoom = zoom()
    hud.setAim(aim)

    game.fps_camera(...view.subarray(0, 5), renderer.resize(), frame.zoom, camera, 16)
    const matrix = floats(camera, 16).slice()
    for (const event of events) {
      renderer.onEvent(event, frame)
      hud.onEvent(event, slot)
      audio.onEvent(event, frame)
    }
    hud.update(frame, matrix)
    renderer.draw({ camera: matrix, view, players, targets, slot, seconds, aim })
  }

  let last = performance.now()
  function tick(now) {
    try {
      update((now - last) / 1000)
    } catch (error) {
      fail(error)
      return
    }
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  nameInput.value = localStorage.getItem(NAME_KEY) ?? ''
  refresh()
  nameInput.focus()
}

function fail(error) {
  console.error(error)
  form.hidden = true
  menu.hidden = false
  errorText.textContent = error.message
  errorText.hidden = false
  menu.style.cursor = 'default'
  document.exitPointerLock?.()
}

start().catch(fail)
