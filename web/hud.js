// Everything drawn over the game in HTML: health, bullets and score, hit marker, damage, deaths, kill feed, chat, name tags and scoreboard.
// Names and messages come from other players, so they only ever go through textContent.

import { PLAYERS, PLAYER_FLOATS } from './net.js'

const HIT = { size: 1, width: 2.5, duration: 160 }
const KILL = { size: 1.5, width: 4, duration: 380 }
const TAG_RANGE = 40
const TAG_HEIGHT = 2.05
const HEAD_HEIGHT = 1.6
const CROUCH_DROP = 0.6
const FEED_ROWS = 5
const FEED_MS = 5000
const CHAT_ROWS = 8
const CHAT_MS = 10000
const BOARD_COLUMNS = 3
const BOARD_ROWS = 17 // per column, before another one starts
const BOARD_COLUMN_WIDTH = 230

const element = (id) => document.getElementById(id)

function nameElement(name, own) {
  const text = document.createElement('bdi')
  text.textContent = name
  if (!own) return text
  const stamp = document.createElement('span')
  stamp.className = 'stamp'
  stamp.append(text)
  return stamp
}

// isClear(ax, ay, az, bx, by, bz) tells whether no block is between two points.
export function createHud(isClear) {
  const hud = element('hud')
  const aim = element('aim')
  const marker = element('marker')
  const crosshair = aim.querySelector('.crosshair')
  const vignette = element('vignette')
  const dead = element('dead')
  const feed = element('feed')
  const board = element('board')
  const chat = element('chat')
  const messages = element('messages')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  const names = Array(PLAYERS).fill('')
  const tags = names.map(() => {
    const tag = document.createElement('bdi')
    tag.hidden = true
    element('tags').append(tag)
    return { tag, visible: false, transform: '' }
  })
  const shown = {}
  let flash
  let killerName = ''
  let roster = []
  // The size of the canvas, not of the window: on phones they differ while bars move or the screen turns.
  const canvas = element('view')
  let width = canvas.clientWidth
  let height = canvas.clientHeight
  new ResizeObserver(() => {
    width = canvas.clientWidth
    height = canvas.clientHeight
    renderBoard()
  }).observe(canvas)

  // Runs apply(value) only when the value differs from the last one.
  function change(key, value, apply) {
    if (shown[key] === value) return
    const before = shown[key]
    shown[key] = value
    apply(value, before)
  }

  function setText(id, value) {
    change(id, value, () => { element(id).textContent = value })
  }

  function mark({ size, width, duration }) {
    const end = reducedMotion.matches ? size : size * 0.8
    flash?.cancel()
    flash = marker.animate([
      { opacity: 1, strokeWidth: width, transform: `scale(${size})` },
      { opacity: 1, strokeWidth: width, offset: 0.4 },
      { opacity: 0, strokeWidth: width, transform: `scale(${end})` },
    ], duration)
  }

  function addToFeed(shooter, victim, slot) {
    const row = document.createElement('li')
    row.append(nameElement(names[shooter], shooter === slot), ' killed ', nameElement(names[victim], victim === slot))
    feed.append(row)
    if (feed.children.length > FEED_ROWS) feed.firstChild.remove()
    row.animate([{ opacity: 1 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], FEED_MS).onfinish = () => row.remove()
  }

  // In the menu the list can scroll. Over the game it is cut to what fits, always with my own row.
  function renderBoard() {
    if (board.hidden) return
    const row = height <= 480 ? 18 : 23
    const available = Math.max(1, Math.min(BOARD_COLUMNS, Math.floor(width * 0.88 / BOARD_COLUMN_WIDTH)))
    // Over the game: what is left after the heading, the padding and, on touch screens, the buttons above.
    const taken = document.body.classList.contains('touch') ? board.offsetTop + 60 : 80
    const rows = Math.max(2, Math.floor((height - taken) / row))
    const fitting = hud.hidden ? PLAYERS : available * rows
    const ranked = roster.map((player, i) => ({ ...player, rank: i + 1 }))
    const list = ranked.slice(0, fitting)
    const me = ranked.find(({ self }) => self)
    if (me && me.rank > fitting) list[fitting - 1] = me

    const columns = Math.min(available, Math.ceil(list.length / (hud.hidden ? BOARD_ROWS : Math.min(BOARD_ROWS, rows))) || 1)
    board.style.setProperty('--row', `${row}px`)
    board.style.setProperty('--columns', columns)
    board.classList.toggle('wide', columns > 1)
    element('count').textContent = `${roster.length} playing${list.length < roster.length ? `, ${list.length} shown` : ''}`
    element('ranks').replaceChildren(...list.map(({ rank, name, kills, deaths, self }) => {
      const item = document.createElement('li')
      const cells = [rank, nameElement(name, self), kills, deaths].map((value) => {
        const cell = document.createElement('span')
        cell.append(value)
        return cell
      })
      cells[0].className = 'rank'
      cells[1].className = 'who'
      item.append(...cells)
      return item
    }))
  }

  function updateHealth(health) {
    setText('health', health)
    change('damage', health, (now, before) => {
      const rest = now <= 40 ? 0.7 - now / 100 : 0
      vignette.style.opacity = rest
      if (now < before) vignette.animate([{ opacity: 1 - now / 200 }, { opacity: rest }], { duration: 500, easing: 'ease-out' })
    })
  }

  function updateDeath(alive, seconds) {
    change('alive', alive, () => {
      aim.toggleAttribute('hidden', !alive)
      dead.hidden = alive
      if (alive) killerName = ''
    })
    if (alive) return
    // The kill event can arrive a moment after the health that shows it.
    change('cause', killerName, () => { element('cause').hidden = !killerName })
    setText('killer', killerName)
    setText('countdown', Math.max(1, Math.ceil(seconds)))
  }

  function updateTags({ view, players, slot }, camera) {
    for (let i = 0; i < PLAYERS; i++) {
      const at = i * PLAYER_FLOATS
      const x = players[at]
      const y = players[at + 1]
      const z = players[at + 2]
      const drop = players[at + 16] * CROUCH_DROP
      const top = y + TAG_HEIGHT - drop
      const w = camera[3] * x + camera[7] * top + camera[11] * z + camera[15]
      const visible = i !== slot && players[at + 15] === 1 && players[at + 10] > 0 && w > 0.1
        && Math.hypot(x - view[0], y - view[1], z - view[2]) <= TAG_RANGE
        && isClear(view[0], view[1], view[2], x, y + HEAD_HEIGHT - drop, z) === 1
      const entry = tags[i]
      if (visible !== entry.visible) {
        entry.visible = visible
        entry.tag.hidden = !visible
      }
      if (!visible) continue
      const clipX = camera[0] * x + camera[4] * top + camera[8] * z + camera[12]
      const clipY = camera[1] * x + camera[5] * top + camera[9] * z + camera[13]
      const screenX = ((clipX / w + 1) / 2 * width).toFixed(1)
      const screenY = ((1 - clipY / w) / 2 * height).toFixed(1)
      const transform = `translate(${screenX}px, ${screenY}px) translate(-50%, -100%)`
      if (transform !== entry.transform) entry.tag.style.transform = entry.transform = transform
    }
  }

  return {
    // The scoreboard moves into the menu while that is open.
    show(playing, joined) {
      hud.hidden = !playing
      if (playing) hud.append(board)
      else element('info').prepend(board)
      board.hidden = playing || !joined
      renderBoard()
    },
    showBoard(visible) {
      if (board.hidden === !visible) return
      board.hidden = !visible
      renderBoard()
    },
    showChat(visible) {
      chat.classList.toggle('open', visible)
      const input = element('message')
      input.hidden = !visible
      input.value = ''
      if (visible) input.focus()
    },
    addMessage({ name, text, self }) {
      const item = document.createElement('li')
      const who = document.createElement('b')
      who.append(nameElement(name, self))
      const words = document.createElement('span')
      words.dir = 'auto'
      words.textContent = text
      item.append(who, ' ', words)
      messages.append(item)
      if (messages.children.length > CHAT_ROWS) messages.firstChild.remove()
      setTimeout(() => item.classList.add('old'), CHAT_MS)
    },
    // A stamp behind the number that fades away.
    onHeal() {
      element('health').animate([
        { background: '#fff', color: '#0a0a0a', boxShadow: '0 0 0 3px #fff' },
        { background: '#fff0', color: '#fff', boxShadow: '0 0 0 3px #fff0' },
      ], { duration: 900, easing: 'ease-in' })
    },
    onEvent(event, slot) {
      const [kind] = event
      const confirmed = event[10] === 1
      if (confirmed && (kind === 3 || kind === 6)) mark(HIT)
      if (confirmed && (kind === 4 || kind === 7)) mark(KILL)
      if (kind !== 7) return
      addToFeed(event[8], event[9], slot)
      if (event[9] === slot) killerName = names[event[8]]
    },
    update(frame, camera) {
      if (frame.slot < 0) return
      const { view } = frame
      setText('kills', view[7])
      setText('deaths', view[8])
      updateHealth(view[9])
      updateDeath(view[10] === 1, view[11])
      setText('ammo', view[13])
      change('reloading', view[10] === 1 && view[14] > 0, (now) => { element('reloading').hidden = !now })
      if (!hud.hidden) updateTags(frame, camera)
    },
    setRoster(list) {
      for (const { slot, name } of list) {
        names[slot] = name
        tags[slot].tag.textContent = name
      }
      roster = list
      renderBoard()
    },
    // Down the sights a dot takes the place of the crosshair.
    setAim(value) {
      change('aim', value.toFixed(2), (now) => {
        crosshair.style.opacity = 1 - now
        element('dot').style.opacity = now
      })
    },
    setMuted(value) {
      element('muted').hidden = !value
      for (const id of ['sound', 'mute']) element(id).textContent = value ? 'unmute' : 'mute'
    },
  }
}
