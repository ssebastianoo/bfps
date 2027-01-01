// Everything drawn over the game in HTML: health, bullets and score, sniper time and scope, hit marker, damage, deaths, kill feed, chat,
// name tags, minimap, the match's score and clock, who won, and the scoreboard.
// Names and messages come from other players, so they only ever go through textContent.

import { PLAYERS, PLAYER_FLOATS, TEAMS } from './net.js'
import { bend, BOLT_CLOSED, boltJolt, isAtPlatform } from './render.js'

const HIT = { size: 1, width: 2.5, duration: 160 }
const KILL = { size: 1.5, width: 4, duration: 380 }
const TAG_RANGE = 80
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
const TOAST_MS = 1400
const HINT_MS = 6000
const TEAM_MS = 3000
const TRAIN = 'the train'
const PLANE = 'the plane'
const SNIPER_RELOAD = 2.5 // must match SNIPER_RELOAD_SECONDS in src/weapon.blood
const SCOPE_JOLT = 150 // vmin per radian the scope moves with the gun

const element = (id) => document.getElementById(id)

// My own things, and my team's, are stamps; without a team they are white.
function stamped(content, team = -1) {
  const stamp = document.createElement('span')
  stamp.className = 'stamp'
  stamp.append(content)
  paint(stamp, true, team)
  return stamp
}

function paint(target, filled, team) {
  const color = TEAMS[team]?.color ?? ''
  target.classList.toggle('stamp', filled)
  target.style.setProperty('--stamp', filled ? color : '')
  target.style.color = filled ? '' : color
}

function nameElement(name, own, team = -1) {
  const text = document.createElement('bdi')
  text.textContent = name
  if (own) return stamped(text, team)
  paint(text, false, team)
  return text
}

const minutes = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

// isClear(ax, ay, az, bx, by, bz, train) tells whether neither a block nor the train is between two points; drawMap(frame) draws the minimap.
export function createHud(isClear, drawMap) {
  const hud = element('hud')
  const aim = element('aim')
  const marker = element('marker')
  const crosshair = aim.querySelector('.crosshair')
  const scope = element('scope')
  const cycle = element('cycle')
  const cycleFill = cycle.querySelector('.fill')
  let bolt = 1 // from setAim
  let cycled
  const toast = element('toast')
  const vignette = element('vignette')
  const dead = element('dead')
  const feed = element('feed')
  const board = element('board')
  const chat = element('chat')
  const messages = element('messages')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  const names = Array(PLAYERS).fill('')
  const teams = Array(PLAYERS).fill(-1)
  const tags = names.map(() => {
    const tag = document.createElement('bdi')
    tag.hidden = true
    element('tags').append(tag)
    return { tag, visible: false, transform: '' }
  })
  const shown = {}
  let flash
  let toasted
  let killerName = ''
  let killerTeam = -1
  let roster = []
  let scores = [0, 0] // of the teams
  let limited = false // whether the match has anything to show at the top
  let winner = null // team or slot while the match is over, as it was when it ended
  // The size of the canvas, not of the window: on phones they differ while bars move or the screen turns.
  const canvas = element('view')
  let width = canvas.clientWidth
  let height = canvas.clientHeight
  let wanted = 1
  let scale = 1
  new ResizeObserver(() => {
    width = canvas.clientWidth
    height = canvas.clientHeight
    fit()
  }).observe(canvas)

  // As big as wanted, unless things would then lie on each other.
  function fit() {
    const touch = document.body.classList.contains('touch')
    const [least, low] = !touch ? [720, 400] : width > 560 ? [640, 270] : [320, 460]
    scale = Math.min(wanted, Math.max(1, Math.min(width / least, height / low)))
    const { style } = document.documentElement
    style.setProperty('--hud', scale)
    // Viewport units would not know about the scale.
    style.setProperty('--wide', `${width / scale}px`)
    style.setProperty('--high', `${height / scale}px`)
    document.body.classList.toggle('low', height / scale < 400)
    document.body.classList.toggle('narrow', width / scale < 1180) // the feed reaches what is at the top in the middle
    renderBoard()
  }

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

  function showToast(ms, ...content) {
    toast.replaceChildren(...content)
    toasted?.cancel()
    toast.hidden = false
    toasted = toast.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], ms)
    toasted.onfinish = () => { toast.hidden = true }
  }

  function addToFeed(shooter, victim, slot, crashed) {
    const row = document.createElement('li')
    // Nobody shot whom the train hit, or who crashed.
    row.append(shooter < 0 ? crashed ? PLANE : TRAIN : nameElement(names[shooter], shooter === slot, teams[shooter]), ' killed ', nameElement(names[victim], victim === slot, teams[victim]))
    feed.append(row)
    if (feed.children.length > FEED_ROWS) feed.firstChild.remove()
    row.animate([{ opacity: 1 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], FEED_MS).onfinish = () => row.remove()
  }

  // The first players of a list, with me in the last row if I am further down.
  function cut(list, rows) {
    const ranked = list.map((player, i) => ({ ...player, rank: i + 1 }))
    const shown = ranked.slice(0, rows)
    const me = ranked.find(({ self }) => self)
    if (me && me.rank > rows) shown[rows - 1] = me
    return shown
  }

  function boardRow(className, ...values) {
    const item = document.createElement('li')
    item.className = className
    const cells = values.map((value) => {
      const cell = document.createElement('span')
      cell.append(value)
      return cell
    })
    cells[0].className = 'rank'
    cells[1].className = 'who'
    item.append(...cells)
    return item
  }

  const playerRow = ({ rank, name, team, kills, deaths, self }) => boardRow('', rank, nameElement(name, self, team), kills, deaths)

  // My team first. Next to each other if there is room, or below each other.
  function teamRows(own, beside, rows) {
    const sides = [own, 1 - own].map((team) => roster.filter((player) => player.team === team))
    // Below each other a small team leaves its rows to the other.
    const room = rows - 2
    const first = beside ? rows - 1 : Math.min(sides[0].length, Math.max(Math.ceil(room / 2), room - sides[1].length))
    const shown = [cut(sides[0], first), cut(sides[1], beside ? rows - 1 : room - first)]
    const items = shown.flatMap((list, side) => {
      const team = side ? 1 - own : own
      const name = document.createElement('b')
      name.textContent = TEAMS[team].name
      paint(name, !side, team)
      const column = [boardRow('team', '', name, scores[team], ''), ...list.map(playerRow)]
      column[0].firstChild.remove()
      if (beside) column.forEach((item, i) => { item.style.gridArea = `${i + 1} / ${side + 1}` })
      return column
    })
    return { items, count: shown[0].length + shown[1].length }
  }

  // In the menu the list can scroll. Over the game it is cut to what fits, always with my own row.
  function renderBoard() {
    if (board.hidden) return
    // In the menu it keeps its size.
    const [wide, high] = hud.hidden ? [width, height] : [width / scale, height / scale]
    const row = high <= 480 ? 18 : 23
    const available = Math.max(1, Math.min(BOARD_COLUMNS, Math.floor(wide * 0.88 / BOARD_COLUMN_WIDTH)))
    // Over the game: what is left after the heading, the padding and, on touch screens, the buttons above.
    // With a mouse it is in the middle, so the match above it takes its room twice.
    const taken = document.body.classList.contains('touch') ? board.offsetTop + 60 : limited ? 136 : 80
    const rows = Math.max(2, Math.floor((high - taken) / row))
    const fitting = hud.hidden ? PLAYERS : available * rows
    const inTeams = roster.length > 0 && roster.every(({ team }) => team >= 0)
    let items, count, columns
    if (inTeams) {
      columns = Math.min(available, 2);
      ({ items, count } = teamRows(roster.find(({ self }) => self)?.team ?? 0, columns === 2, hud.hidden ? PLAYERS + 2 : Math.max(4, rows)))
    } else {
      const list = cut(roster, fitting)
      items = list.map(playerRow)
      count = list.length
      columns = Math.min(available, Math.ceil(count / (hud.hidden ? BOARD_ROWS : Math.min(BOARD_ROWS, rows))) || 1)
    }
    board.style.setProperty('--row', `${row}px`)
    board.style.setProperty('--columns', columns)
    // One width for every row, with a gap however many kills there are.
    const numbers = [...roster.flatMap(({ kills, deaths }) => [kills, deaths]), ...(inTeams ? scores : [])]
    board.style.setProperty('--digits', Math.max(3, ...numbers.map((number) => String(number).length)))
    board.classList.toggle('wide', columns > 1)
    board.classList.toggle('beside', inTeams && columns > 1)
    element('count').textContent = `${roster.length} playing${count < roster.length ? `, ${count} shown` : ''}`
    element('ranks').replaceChildren(...items)
  }

  // At the top: my side, the clock and the other side. That is the other team, or the best of the others.
  function updateMatch({ match, slot, view }) {
    const rules = match?.rules
    change('limited', Boolean(rules && (rules.teams || rules.kills || rules.minutes)), (now) => {
      limited = now
      hud.classList.toggle('limited', now)
      element('match').hidden = !now
      renderBoard()
    })
    change('over', Boolean(match?.over), (now) => {
      hud.classList.toggle('over', now)
      element('over').hidden = !now
    })
    if (!limited) return
    change('scores', match.scores.join(), () => {
      scores = [...match.scores]
      renderBoard()
    })
    const own = rules.teams ? match.teams[slot] : -1
    let mine = `you ${view[7]}`
    let other = ''
    if (own >= 0) {
      mine = `${TEAMS[own].name} ${scores[own]}`
      other = `${scores[1 - own]} ${TEAMS[1 - own].name}`
    } else {
      const rival = roster.find(({ self }) => !self)
      if (rival) other = `${rival.kills} ${rival.kills < view[7] ? 'second' : rival.kills > view[7] ? 'leader' : 'tied'}`
    }
    setText('match-own', mine)
    setText('match-rival', other)
    change('side', own, () => {
      paint(element('match-own'), true, own)
      paint(element('match-rival'), false, own < 0 ? -1 : 1 - own)
    })
    setText('match-clock', match.over ? 'over' : match.left < 0 ? '' : minutes(match.left))
    setText('match-limit', rules.kills && !match.over ? `to ${rules.kills}` : '')
  }

  function updateOver({ match, slot }) {
    if (!match?.over) {
      winner = null
      return
    }
    const by = match.winner
    // When the winner leaves, the server says nobody won.
    if (winner === null || by >= 0 && winner !== by) {
      winner = by
      const { teams } = match.rules
      const name = teams ? TEAMS[by]?.name : by === slot ? 'you' : names[by]
      element('winner').replaceChildren(...by < 0 ? ['a tie'] : [stamped(nameElement(name, false), teams ? by : -1), ' won'])
    }
    setText('next', Math.max(1, match.left))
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
    change('killer-team', killerTeam, (team) => paint(element('killer').parentElement, true, team))
    setText('countdown', Math.max(1, Math.ceil(seconds)))
  }

  // While the sniper cannot fire, a ring round the crosshair fills up; when it can, the ring springs out.
  function updateCycle(view) {
    const reload = view[10] === 1 && view[15] > 0 && view[14] > 0 ? 1 - Math.min(view[14] / SNIPER_RELOAD, 1) : 1
    const ready = Math.min(bolt, reload)
    change('cycle', Math.round(ready * 200) / 200, (now, before = 1) => {
      cycleFill.style.strokeDashoffset = 1 - now
      if (now < 1) {
        cycled?.cancel()
        cycle.hidden = false
        return
      }
      if (cycle.hidden) return
      // Done: springs out, unless it ended early by dying or the sniper running out.
      if (before < 0.8 || reducedMotion.matches) {
        cycle.hidden = true
        return
      }
      cycled = cycle.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.4)' }], { duration: 220, easing: 'ease-out' })
      cycled.onfinish = () => { cycle.hidden = true }
    })
  }

  function updateTags({ view, players, slot, train, lens, match }, camera) {
    const own = match?.teams[slot] ?? -1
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
        && (own >= 0 && match.teams[i] === own || isClear(view[0], view[1], view[2], x, y + HEAD_HEIGHT - drop, z, train) === 1)
      const entry = tags[i]
      if (visible !== entry.visible) {
        entry.visible = visible
        entry.tag.hidden = !visible
      }
      if (!visible) continue
      const clipX = camera[0] * x + camera[4] * top + camera[8] * z + camera[12]
      const clipY = camera[1] * x + camera[5] * top + camera[9] * z + camera[13]
      const [bentX, bentY] = bend(lens, clipX / w, clipY / w)
      const screenX = ((bentX + 1) / 2 * width).toFixed(1)
      const screenY = ((1 - bentY) / 2 * height).toFixed(1)
      const transform = `translate(${screenX}px, ${screenY}px) translate(-50%, -100%)`
      if (transform !== entry.transform) entry.tag.style.transform = entry.transform = transform
    }
  }

  return {
    // The scoreboard moves into the menu while that is open.
    show(playing, joined) {
      if (!joined) {
        // The next match may be another one, with others in it.
        names.fill('')
        teams.fill(-1)
        winner = null
        messages.replaceChildren()
        feed.replaceChildren()
      }
      hud.hidden = !playing
      if (playing) hud.append(board)
      else element('info').prepend(board)
      board.hidden = playing || !joined
      fit() // the menu can also switch to touch and back
    },
    setSize(size) {
      wanted = size
      fit()
    },
    scale: () => scale,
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
    addMessage({ slot, name, text, self }) {
      const item = document.createElement('li')
      const who = document.createElement('b')
      who.append(nameElement(name, self, teams[slot]))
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
    // Fire pressed while the sniper is still working: the ring answers.
    onDryFire() {
      if (cycle.hidden || reducedMotion.matches) return
      cycleFill.animate([{ strokeWidth: 3.5 }, { strokeWidth: 1.5 }], { duration: 200, easing: 'ease-out' })
    },
    onEvent(event, slot) {
      const [kind] = event
      const confirmed = event[10] === 1
      if (confirmed && (kind === 3 || kind === 6)) mark(HIT)
      if (confirmed && (kind === 4 || kind === 7)) mark(KILL)
      if (kind === 10 && event[9] === slot) showToast(TOAST_MS, stamped('sniper'))
      if (kind === 12 && event[9] === slot) mark(HIT)
      if (kind === 11 && event[9] === slot) showToast(HINT_MS, stamped('plane'), ' forward to go, look up to climb')
      if (kind !== 7) return
      const crashed = event[7] === 0
      addToFeed(event[8], event[9], slot, crashed)
      if (event[9] !== slot) return
      killerName = event[8] < 0 ? crashed ? PLANE : TRAIN : names[event[8]]
      killerTeam = teams[event[8]] ?? -1
    },
    update(frame, camera) {
      if (frame.slot < 0) return
      const { view } = frame
      setText('kills', view[7])
      setText('deaths', view[8])
      updateHealth(view[9])
      updateDeath(view[10] === 1, view[11])
      setText('ammo', view[13])
      // Seconds left with a sniper; where everybody always has one there is nothing to count.
      change('sniper', view[10] === 1 && view[15] > 0 && frame.match?.rules.snipers !== 2 ? Math.ceil(view[15]) : 0, (now) => {
        element('sniper-left').hidden = !now
        element('sniper').textContent = now
      })
      change('plane', view[10] === 1 && view[17] > 0 ? Math.ceil(view[17]) : 0, (now) => {
        element('plane-left').hidden = !now
        element('plane').textContent = now
      })
      change('get-off', view[10] === 1 && frame.aboard && isAtPlatform(view), (now) => { element('get-off').hidden = !now })
      change('reloading', view[10] === 1 && view[14] > 0, (now) => { element('reloading').hidden = !now })
      updateCycle(view)
      updateMatch(frame)
      updateOver(frame)
      if (hud.hidden) return
      // Put in a team, or moved to the other: the mark at the top answers.
      change('team', frame.match?.teams[frame.slot] ?? -1, (team) => {
        if (team < 0) return
        const { color } = TEAMS[team]
        element('match-own').animate([{ boxShadow: `0 0 0 3px ${color}` }, { boxShadow: `0 0 0 3px ${color}`, offset: 0.6 }, { boxShadow: `0 0 0 0 ${color}00` }], TEAM_MS)
      })
      updateTags(frame, camera)
      drawMap(frame)
    },
    setRoster(list) {
      for (const { slot, name, team } of list) {
        names[slot] = name
        teams[slot] = team
        tags[slot].tag.textContent = name
        paint(tags[slot].tag, false, team)
      }
      roster = list
      renderBoard()
    },
    // Down the sights a dot takes the place of the crosshair. With a sniper the scope fades in at the end and takes the dot's.
    // "progress" is how far the bolt is worked: the scope jolts with it, and stays dim until the bolt is closed.
    setAim(value, sniper, progress = 1) {
      bolt = progress
      const scoped = sniper ? Math.min(Math.max((value - 0.5) / 0.2, 0), 1) : 0
      change('aim', `${value.toFixed(2)} ${scoped.toFixed(2)}`, () => {
        crosshair.style.opacity = 1 - value
        element('dot').style.opacity = value * (1 - scoped)
        scope.style.opacity = scoped
        scope.hidden = !scoped
      })
      const [yaw, pitch] = scoped ? boltJolt(progress) : [0, 0]
      const dim = scoped && progress < BOLT_CLOSED ? 0.35 * Math.min(1, (BOLT_CLOSED - progress) / 0.08) : 0
      change('jolt', `${(yaw * SCOPE_JOLT).toFixed(2)} ${(-pitch * SCOPE_JOLT).toFixed(2)} ${dim.toFixed(2)}`, (now) => {
        const [x, y, shade] = now.split(' ')
        scope.style.transform = `translate(${x}vmin, ${y}vmin)`
        scope.style.setProperty('--dim', shade)
      })
    },
    setMuted(value) {
      element('muted').hidden = !value
      for (const id of ['sound', 'mute']) element(id).textContent = value ? 'unmute' : 'mute'
    },
  }
}
