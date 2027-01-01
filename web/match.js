// The matches in the menu: which one to join, private ones with their code and rules, and the page about the one being played.
// Names come from other players: only through textContent.

import { resetMenu } from './menu.js'
import { TEAMS } from './net.js'

const KEY = 'blood-fps-rules'
const OFF_ON = [[false, 'off'], [true, 'on']]
const RULES = [
  { name: 'teams', label: 'mode', choices: [[false, 'free-for-all'], [true, 'teams']] },
  { name: 'kills', label: 'kills to win', choices: [[0, 'none'], [25, '25'], [50, '50'], [75, '75'], [100, '100']] },
  { name: 'minutes', label: 'minutes', choices: [[0, 'none'], [5, '5'], [10, '10'], [20, '20']] },
  { name: 'friendly', label: 'friendly fire', choices: OFF_ON },
  { name: 'snipers', label: 'snipers', choices: [[0, 'none'], [1, 'some'], [2, 'only']] },
]
const DEFAULTS = { teams: true, kills: 50, minutes: 10, friendly: false, snipers: 1 }
const CODE = /^[a-hjkmnp-z2-9]{6}$/
const IN_LINK = /#([a-z0-9]{6})(?![a-z0-9])/
const COPIED_MS = 1500
const SURE_MS = 3000 // how long a remove button waits for its second click

const element = (id) => document.getElementById(id)

/** The code in what somebody typed or pasted, which may be a whole link; null if there is none. */
function readCode(text) {
  const plain = text.toLowerCase()
  const code = IN_LINK.exec(plain)?.[1] ?? plain.replace(/\s/g, '')
  return CODE.test(code) ? code : null
}

// Anything stored may be old or edited by hand.
function loadRules() {
  let saved = {}
  try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {} } catch {}
  return Object.fromEntries(RULES.map(({ name, choices }) =>
    [name, choices.some(([value]) => value === saved[name]) ? saved[name] : DEFAULTS[name]]))
}

/** As the server takes them: without teams there is no friendly fire. */
const clean = (rules) => ({ ...rules, friendly: rules.teams && rules.friendly })
const isSame = (a, b) => RULES.every(({ name }) => a[name] === b[name])

function button(className, text) {
  const made = document.createElement('button')
  made.type = 'button'
  made.className = className
  made.textContent = text
  return made
}

// The same button stays in place whatever arrives, so none of this may replace one.
function choose(made, on) {
  made.classList.toggle('stamp', on)
  made.setAttribute('aria-pressed', on)
}

/** Fills a list with a row for every rule. Returns what shows the given rules in it. */
function createRules(list, change) {
  const rows = RULES.map(({ name, label, choices }) => {
    const row = document.createElement('div')
    const title = document.createElement('dt')
    title.textContent = label
    const values = document.createElement('dd')
    values.className = 'choices'
    values.setAttribute('role', 'group')
    values.setAttribute('aria-label', label)
    const buttons = choices.map(([value, text]) => {
      const made = button('choice', text)
      made.addEventListener('click', () => change(name, value))
      return { made, value }
    })
    values.append(...buttons.map(({ made }) => made))
    row.append(title, values)
    list.append(row)
    return { name, row, buttons }
  })
  return (rules) => {
    for (const { name, row, buttons } of rows) {
      if (name === 'friendly') row.hidden = !rules.teams
      for (const { made, value } of buttons) choose(made, value === rules[name])
    }
  }
}

function describe({ teams, kills, minutes, friendly, snipers }) {
  const ends = []
  if (kills) ends.push(`first ${teams ? 'team ' : ''}to ${kills} kill${kills === 1 ? '' : 's'}`)
  if (minutes) ends.push(`${minutes} minute${minutes === 1 ? '' : 's'}`)
  return [
    ends.join(', or ') || 'no end',
    ...teams ? [`friendly fire ${friendly ? 'on' : 'off'}`] : [],
    ['no snipers', 'snipers lie around', 'everybody has a sniper'][snipers],
  ].join('. ') + '.'
}

/** Copies what an element says. Without https there is only the old way; if that fails too, the text stays selected. */
async function copy(from) {
  try {
    await navigator.clipboard.writeText(from.textContent)
    return true
  } catch {
    const selection = getSelection()
    selection.selectAllChildren(from)
    const copied = document.execCommand('copy')
    if (copied) selection.removeAllRanges()
    return copied
  }
}

/** play, setRules, kick, setTeam and leave are called straight from a click or key press. */
export function createMatchMenu({ play, setRules, kick, setTeam, leave }) {
  const modes = [...element('modes').querySelectorAll('button')]
  const thirdMode = element('mode-private')
  const codeInput = element('code')
  const codeError = element('code-error')
  const link = element('match-link')
  const applyButton = element('apply')
  const teamButtons = TEAMS.map(({ color }, team) => {
    const made = button('choice', '')
    made.style.setProperty('--team', color)
    made.addEventListener('click', () => {
      if (made.getAttribute('aria-disabled') !== 'true') setTeam(team)
    })
    return made
  })
  element('teams').prepend(...teamButtons)

  let chosen = 'ffa' // 'ffa', 'teams', 'new' or the code
  let code = null // of the private match in the third button
  let created = loadRules()
  let match = null
  let roster = []
  let draft = null // what the host picked and has not applied yet
  const players = new Map() // slot -> its row in the host's list

  function showChoice() {
    const own = chosen === 'new' ? 'new' : code
    thirdMode.hidden = !own
    thirdMode.dataset.value = own ?? ''
    thirdMode.textContent = own === 'new' ? 'new private match' : `match ${own}`
    for (const mode of modes) choose(mode, mode.dataset.value === chosen)
  }

  function pick(value) {
    chosen = value
    showChoice()
  }

  function setHash(value) {
    const hash = value ? `#${value}` : ''
    if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash)
  }

  function readHash() {
    const found = match ? null : readCode(location.hash)
    if (!found) return
    code = found
    pick(found)
    resetMenu() // where the choice is
  }

  // Errors, and the name if it is missing, are on the first page.
  function start(value) {
    pick(value)
    resetMenu()
    play()
  }

  for (const mode of modes) mode.addEventListener('click', () => pick(mode.dataset.value))
  // Next to a button is not on the page's one big button.
  element('modes').addEventListener('click', (event) => event.stopPropagation())

  element('by-code').addEventListener('submit', (event) => {
    event.preventDefault()
    const found = readCode(codeInput.value)
    codeError.hidden = Boolean(found)
    if (!found) return codeInput.focus()
    codeInput.value = code = found
    start(found)
  })
  codeInput.addEventListener('input', () => {
    codeError.hidden = true
    if (codeInput.value.includes('#')) codeInput.value = readCode(codeInput.value) ?? codeInput.value
  })

  const showCreated = createRules(element('new-rules'), (name, value) => {
    created = { ...created, [name]: value }
    try { localStorage.setItem(KEY, JSON.stringify(created)) } catch {} // still counts, just not kept
    showCreated(created)
  })
  element('create').addEventListener('click', () => start('new'))

  const showDraft = createRules(element('host-rules'), (name, value) => {
    draft = { ...draft ?? match.rules, [name]: value }
    showMatch()
  })
  applyButton.addEventListener('click', () => {
    if (draft) setRules(clean(draft))
  })
  element('leave').addEventListener('click', leave)

  for (const [id, from] of [['copy-code', element('match-code')], ['copy-link', link]]) {
    const copier = element(id)
    let timer
    copier.addEventListener('click', async () => {
      copier.textContent = await copy(from) ? 'copied' : 'selected'
      clearTimeout(timer)
      timer = setTimeout(() => { copier.textContent = 'copy' }, COPIED_MS)
    })
  }

  function createPlayer(slot) {
    const row = document.createElement('li')
    const name = document.createElement('bdi')
    const remove = button('choice', 'remove')
    let timer
    const calm = () => {
      clearTimeout(timer)
      timer = null
      remove.textContent = 'remove'
    }
    // Twice, as the list may move just before the click, and who is removed cannot come back.
    remove.addEventListener('click', () => {
      if (timer) {
        calm()
        kick(slot)
        return
      }
      remove.textContent = 'sure?'
      timer = setTimeout(calm, SURE_MS)
    })
    row.append(name, remove)
    return { row, name, calm }
  }

  // Only rows of who came or left are touched, in the order they came, so a click or the focus is never lost to an update.
  function showPlayers() {
    const others = match.isHost ? roster.filter(({ slot }) => slot !== match.slot) : []
    for (const [slot, { row, calm }] of players) {
      if (others.some((player) => player.slot === slot)) continue
      calm()
      row.remove()
      players.delete(slot)
    }
    for (const { slot, name, team } of others) {
      let player = players.get(slot)
      if (!player) {
        player = createPlayer(slot)
        players.set(slot, player)
        element('match-players').append(player.row)
      }
      if (player.name.textContent !== name) {
        player.calm() // somebody else has the slot now
        player.name.textContent = name
      }
      player.name.style.color = TEAMS[team]?.color ?? ''
    }
    element('alone').hidden = others.length > 0
  }

  function showTeams() {
    const mine = roster.find(({ slot }) => slot === match.slot)?.team ?? -1
    const sizes = TEAMS.map((_, team) => roster.filter((player) => player.team === team).length)
    // The server refuses these, in public matches only.
    const isFull = (team) => match.mode !== 'private' && mine >= 0 && team !== mine && sizes[team] + 1 > sizes[mine]
    teamButtons.forEach((made, team) => {
      made.textContent = `${TEAMS[team].name} ${sizes[team]}`
      choose(made, team === mine)
      made.setAttribute('aria-disabled', isFull(team))
    })
    element('uneven').hidden = !teamButtons.some((_, team) => isFull(team))
  }

  function showMatch() {
    if (!match) return
    const { rules, isHost } = match
    const isPrivate = match.mode === 'private'
    element('match-mode').textContent = rules.teams ? 'team deathmatch' : 'free-for-all'
    for (const row of document.querySelectorAll('.private-only')) row.hidden = !isPrivate
    if (isPrivate) {
      const url = `${location.origin}${location.pathname}#${match.code}`
      // Writing the same again would drop a selection.
      if (link.textContent !== url) {
        link.textContent = url
        element('match-code').textContent = match.code
      }
      element('match-host').textContent = isHost ? 'you' : roster.find(({ slot }) => slot === match.host)?.name ?? ''
    }
    element('team-row').hidden = !rules.teams
    if (rules.teams) showTeams()

    element('rules-row').hidden = isHost
    element('match-rules').textContent = describe(rules)
    element('hosting').hidden = !isHost
    if (draft && isSame(clean(draft), rules)) draft = null
    showDraft(draft ?? rules)
    applyButton.setAttribute('aria-disabled', !draft)
    showPlayers()
  }

  function setMatch(next) {
    if (!next || !next.isHost || next.code !== match?.code) draft = null
    match = next
    if (!match) {
      roster = []
      readHash() // a link may have been opened meanwhile
      return
    }
    // Kept after leaving, too: a rejoin gets back in.
    code = match.code || null
    setHash(code)
    pick(code ?? match.mode)
    showMatch()
  }

  function setRoster(list) {
    roster = list
    showMatch()
  }

  function forget() {
    code = null
    setHash(null)
    pick('ffa')
  }

  window.addEventListener('hashchange', readHash)
  showCreated(created)
  showChoice()
  readHash()

  return {
    choice: () => ({ match: chosen, rules: clean(created) }),
    setMatch,
    setRoster,
    forget,
  }
}
