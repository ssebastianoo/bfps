// Touch controls: a stick on the left, buttons, and dragging anywhere else to look around.
// They end up as the same key codes as the keyboard's, so the rest of the game knows nothing about them.

const CODES = { jump: 'Space', crouch: 'KeyC', reload: 'KeyR' }
const TOGGLES = ['aim', 'crouch', 'scores'] // on from one tap to the next, the others while a finger is on them
const CLICKS = ['menu', 'chat']
// Clockwise from forward, 45 degrees apart.
const DIRECTIONS = [
  ['KeyW'], ['KeyW', 'KeyD'], ['KeyD'], ['KeyS', 'KeyD'],
  ['KeyS'], ['KeyS', 'KeyA'], ['KeyA'], ['KeyW', 'KeyA'],
]
const STICK_WIDTH = 0.45 // of the screen, from the left
const RADIUS = 56
// Starting takes more than going on, so a thumb resting on a limit does not flicker.
const WALK = [14, 9]
const SPRINT = [54, 46]
const TURN = 0.65 // in steps of 45 degrees: over half of one, so directions do not flicker either

/** `look` gets CSS pixels, down is positive; `menu` and `chat` run inside a user activation.
    `scale()` is how much bigger than normal the controls are drawn. */
export function createTouch({ look, menu, chat, scores, scale }) {
  const root = document.getElementById('touch')
  const stick = document.getElementById('stick')
  const knob = document.getElementById('knob')
  const buttons = new Map([...root.querySelectorAll('[data-touch]')].map((button) => [button.dataset.touch, button]))

  // By pointer id. A finger that is not in here does nothing until it is lifted and put down again.
  const fingers = new Map()
  const toggled = new Set()
  const tapped = new Set() // since the last read, so a tap shorter than a frame still counts
  const armed = new Set() // menu and chat, from the press to the click
  let direction = -1 // in DIRECTIONS, or -1 in the dead zone
  let sprinting = false

  const isHeld = (name) => [...fingers.values()].some((finger) => finger.name === name)
  const isOn = (name) => TOGGLES.includes(name) ? toggled.has(name) : isHeld(name)

  function showButtons() {
    for (const [name, button] of buttons) button.classList.toggle('on', isOn(name))
  }

  function resetStick() {
    direction = -1
    sprinting = false
    stick.hidden = true
    knob.style.transform = 'translate(0px, 0px)'
  }

  function moveStick(x, y) {
    const distance = Math.hypot(x, y)
    // The thumb may leave the rim, the knob stays on it.
    const scale = Math.min(1, RADIUS / (distance || 1))
    knob.style.transform = `translate(${x * scale}px, ${y * scale}px)`

    if (distance < WALK[direction < 0 ? 0 : 1]) direction = -1
    else {
      const angle = (Math.atan2(x, -y) / (Math.PI / 4) + 8) % 8
      const off = Math.abs(angle - direction)
      if (direction < 0 || Math.min(off, 8 - off) > TURN) direction = Math.round(angle) % 8
    }
    const forward = direction >= 0 && DIRECTIONS[direction].includes('KeyW')
    sprinting = forward && distance >= SPRINT[sprinting ? 1 : 0]
  }

  function press(name) {
    if (CLICKS.includes(name)) armed.add(name)
    else if (!TOGGLES.includes(name)) tapped.add(name)
    else if (!toggled.delete(name)) {
      toggled.add(name)
      tapped.add(name)
    }
    if (name === 'scores') scores(toggled.has(name))
  }

  function onDown(event) {
    event.preventDefault() // no mouse events, which would shoot; a click still comes
    const button = event.target.closest('[data-touch]')
    const { pointerId, clientX: x, clientY: y } = event
    const target = button ?? root
    target.setPointerCapture(pointerId)
    const box = root.getBoundingClientRect()
    let name = button?.dataset.touch ?? 'look'
    if (!button && x - box.left < box.width * STICK_WIDTH && !isHeld('stick')) {
      name = 'stick'
      stick.style.left = `${(x - box.left) / scale()}px`
      stick.style.top = `${(y - box.top) / scale()}px`
      stick.hidden = false
    }
    fingers.set(pointerId, { name, x, y })
    if (button) press(name)
    showButtons()
  }

  function onMove(event) {
    const finger = fingers.get(event.pointerId)
    if (!finger) return
    // Not movementX: browsers disagree on its unit.
    const x = event.clientX - finger.x
    const y = event.clientY - finger.y
    if (finger.name === 'stick') moveStick(x / scale(), y / scale()) // from where the thumb landed
    else if (finger.name === 'look' || finger.name === 'fire') {
      finger.x = event.clientX
      finger.y = event.clientY
      if (x || y) look(x, y)
    }
  }

  function onUp(event) {
    const finger = fingers.get(event.pointerId)
    if (!finger) return
    fingers.delete(event.pointerId)
    if (event.type === 'pointercancel') armed.delete(finger.name)
    if (finger.name === 'stick') resetStick()
    showButtons()
  }

  // Browsers only click for a finger that is alone on the screen, and here a thumb is often on the stick.
  // So a lifted finger clicks by itself. That counts as a user activation just the same.
  function onTouchEnd(event) {
    if (event.cancelable) event.preventDefault() // no second click from the browser
    for (const { target, clientX, clientY } of event.changedTouches) {
      const button = target.closest('[data-touch]')
      if (!button || !armed.delete(button.dataset.touch)) continue
      if (button.contains(document.elementFromPoint(clientX, clientY))) button.click()
    }
  }

  function release() {
    fingers.clear()
    toggled.clear()
    tapped.clear()
    armed.clear()
    resetStick()
    showButtons()
  }

  /** Turns off what stays on by itself, but keeps the fingers that are down. */
  function stand() {
    toggled.delete('aim')
    toggled.delete('crouch')
    showButtons()
  }

  function read() {
    const isActive = (name) => tapped.has(name) || isOn(name)
    const codes = direction < 0 ? [] : [...DIRECTIONS[direction]]
    if (sprinting) codes.push('ShiftLeft')
    for (const name in CODES) if (isActive(name)) codes.push(CODES[name])
    const frame = { codes, fire: isActive('fire'), aim: isActive('aim') }
    tapped.clear()
    return frame
  }

  root.addEventListener('pointerdown', onDown)
  root.addEventListener('pointermove', onMove)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, onUp)
  root.addEventListener('touchend', onTouchEnd, { passive: false })
  buttons.get('menu').addEventListener('click', () => menu())
  buttons.get('chat').addEventListener('click', () => chat())

  // The rules in style.css are not enough on iOS, which still zooms, selects text and shows its magnifier.
  for (const type of ['touchstart', 'touchmove', 'gesturestart', 'selectstart', 'contextmenu']) {
    root.addEventListener(type, (event) => {
      // Those two are left alone until the finger lifts, so that nothing keeps iOS from opening the keyboard.
      if (type === 'touchstart' && CLICKS.includes(event.target.closest('[data-touch]')?.dataset.touch)) return
      if (event.cancelable) event.preventDefault()
    }, { passive: false })
  }

  return { read, release, stand }
}
