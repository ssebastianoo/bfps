// The multiplayer client: connection, prediction of my own player, and interpolation of everything else.
//
// Wire format, little endian. Time is counted in server ticks of 1/60 s.
// Input, binary, client to server:
//   f64 tick the others were shown at, then per step: u16 keys, f32 yaw, f32 pitch (NaN keeps the look).
// Snapshot, binary, server to client:
//   u32 tick, u32 steps of mine handled so far, my exact PLAYER record (22 x f32),
//   u8 count, then per player (23 bytes): u8 slot, i16 position x3, i8 velocity x3, u16 yaw, i16 pitch,
//     u8 grounded, u8 health, u16 kills, u16 deaths, u8 flash, u8 crouch, u8 holding (1 a sniper, 2 flying the plane)
//     (cooldown, respawn time, ammo and reload time are only in my own record, for others they are 0;
//     so are the sniper's and the plane's seconds, which are 1 or 0 for others. Whoever rides the train is where the train
//     of this tick has them, but in my own record where the train my page showed has me)
//   10 targets (11 bytes): i16 centre x3, u8 radius, u8 health, u8 flash, u16 age
//   4 pickups (7 bytes): i16 position on the ground x3, u8 present
//   u8 whether the plane is in the hangar
//   4 x u32: the train's Rush in src/train.blood
//   u8 whether the match is over, i8 winner (a team, or a slot without teams; -1 nobody), u16 score of each team x2,
//   u16 seconds left (65535 without a limit; when it is over, until the next one starts)
//   u8 count, then per event (19 bytes): u8 kind, f32 position x3, i8 normal x3, i8 target, i8 shooter, i8 victim
// Text is JSON. From a client:
//   { name, id, version, match?, rules? } to join: match is "ffa" (also without it), "teams", "new" for a private match
//     with these rules, or the code of one
//   { chat: text }; { team: 0 | 1 } to change sides; from the host of a private match also { rules } and { kick: slot }
//   rules are { teams: bool, kills, minutes (0 is no limit), friendly: bool, snipers: 0 none | 1 lying around | 2 everybody }
// From the server, to everyone in the match:
//   { slot?, match: { code ("" in public ones), mode: "ffa" | "teams" | "private", host: slot or -1, rules },
//     roster: [[slot, name, team or -1]] } whenever any of it changes; slot only for who just joined
//   { chat: text, slot }
// The server refuses and kicks by closing with a readable reason.

/** Has to be the one in server/server.blood. Raise both whenever an old page would no longer work. */
export const VERSION = 13
/** The server's reason for refusing another version. */
export const VERSION_MISMATCH = 'version mismatch: hard-reload the page'
export const PLAYERS = 50
/** By the number the server gives a team; -1 is none. */
export const TEAMS = [{ name: 'blue', color: '#4aa3ff' }, { name: 'orange', color: '#ff9a3c' }]
export const PLAYER_FLOATS = 22
export const TARGETS = 10
export const TARGET_FLOATS = 8
/** Sniper rifles: x, y, z, present. */
export const PICKUPS = 4
export const PICKUP_FLOATS = 4
export const EVENT_FLOATS = 10
export const PLAYER_BYTES = 23
export const TARGET_BYTES = 11
export const PICKUP_BYTES = 7
export const EVENT_BYTES = 19
export const INPUT_HEADER = 8
export const STEP_BYTES = 10
export const TICKS_PER_SECOND = 60
// Numbers are multiplied by these on the wire.
export const SCALE = {
  metres: 120, speed: 8, yaw: 65535 / (2 * Math.PI), pitch: 20000, flash: 255, crouch: 255,
  radius: 100, age: 100, normal: 127,
}

const TAU = 2 * Math.PI
const PITCH_LIMIT = 1.55
const EYE_HEIGHT = 1.7
const CROUCH_DROP = 0.6
const STEP = 1 / TICKS_PER_SECOND
const JUMP = 16
const FIRE = 64
const RELOAD = 256
/** The kind of the event when someone appears. */
export const SPAWN = 8
/** In my record: where the front of the train was in the last step. */
const TRAIN = 20
/** Seconds of flight left, more than 0 in the plane. */
const PLANE = 21
/** Where the plane points when someone gets in: at the arena. */
const PLANE_YAW = Math.PI / 2
/** TRACK_TURN and TRACK_SHIFT in src/train.blood: the front of the train is one number for both tracks. */
const TRACK_TURN = 300
const TRACK_SHIFT = 450
/** Whether that front is on the second track, which axis runs along it (0 is x, 2 is z), and where on it the front is. */
export const onTrack = (train) => train >= TRACK_TURN
  ? { turned: true, axis: 2, front: train - TRACK_SHIFT }
  : { turned: false, axis: 0, front: train }
/** Longer frames (a background tab) are cut to this, so at most 6 steps are made at once. */
const MAX_FRAME = 0.1
/** How far in the past the others are shown. */
const DELAY_TICKS = 6
const MAX_SNAPSHOTS = 60
/** A bigger jump between snapshots, or a bigger correction, is a teleport. */
const TELEPORT = 2
const SMOOTHING = 12
/** How fast the eye catches up with feet that took a step of a stair, which is at most STEP_HEIGHT in src/player.blood. */
const STAIR_SMOOTHING = 20
const STEP_HEIGHT = 0.35
const JOIN_MS = 8000
const SILENCE_SECONDS = 5
const ID_KEY = 'blood-fps-id'
/** UTF-16 units; the server cuts to 120 visible characters. */
const MAX_CHAT = 1320
const NO_LIMIT = 65535

function decode(buffer) {
  const data = new DataView(buffer)
  let at = 0
  const u8 = () => data.getUint8(at++)
  const i8 = () => data.getInt8(at++)
  const u16 = () => data.getUint16((at += 2) - 2, true)
  const i16 = () => data.getInt16((at += 2) - 2, true)
  const u32 = () => data.getUint32((at += 4) - 4, true)
  const f32 = () => data.getFloat32((at += 4) - 4, true)
  const metres = () => i16() / SCALE.metres

  const tick = u32()
  const handled = u32()
  const me = Float32Array.from({ length: PLAYER_FLOATS }, f32)
  const players = new Float32Array(PLAYERS * PLAYER_FLOATS)
  for (let count = u8(); count > 0; count--) {
    const slot = u8()
    players.set([
      metres(), metres(), metres(), i8() / SCALE.speed, i8() / SCALE.speed, i8() / SCALE.speed,
      u16() / SCALE.yaw, i16() / SCALE.pitch, u8(), 0, u8(), 0,
      u16(), u16(), u8() / SCALE.flash, 1, u8() / SCALE.crouch, 0, 0, ...((holding) => [holding & 1, 0, holding >> 1 & 1])(u8()),
    ], slot * PLAYER_FLOATS)
  }
  const targets = new Float32Array(TARGETS * TARGET_FLOATS)
  for (let i = 0; i < TARGETS; i++) {
    const place = [metres(), metres(), metres(), u8() / SCALE.radius]
    const health = u8()
    targets.set([...place, health, health > 0 ? 1 : 0, u8() / SCALE.flash, u16() / SCALE.age], i * TARGET_FLOATS)
  }
  const pickups = new Float32Array(PICKUPS * PICKUP_FLOATS)
  for (let i = 0; i < PICKUPS; i++) pickups.set([metres(), metres(), metres(), u8()], i * PICKUP_FLOATS)
  const plane = u8() === 1
  const rush = [u32(), u32(), u32(), u32()]
  const score = { over: u8() === 1, winner: i8(), scores: [u16(), u16()], left: u16() }
  if (score.left === NO_LIMIT) score.left = -1
  const events = []
  for (let count = u8(); count > 0; count--) {
    events.push(Float32Array.of(
      u8(), f32(), f32(), f32(), i8() / SCALE.normal, i8() / SCALE.normal, i8() / SCALE.normal, i8(), i8(), i8(), 0,
    ))
  }
  return { tick, handled, me, players, targets, pickups, plane, rush, score, events }
}

const lerp = (a, b, t) => a + (b - a) * t

function lerpAngle(a, b, t) {
  const turn = b - a
  return a + (turn - Math.round(turn / TAU) * TAU) * t
}

/** Position and crouch: what is smoothed between steps. Aboard the train the way along the track counts from its front, or the wagon would shake around me. */
function poseOf(record, aboard) {
  const pose = [record[0], record[1], record[2], record[16]]
  const { axis, front } = onTrack(record[TRAIN])
  if (aboard) pose[axis] -= front
  return pose
}
const eyeHeight = (crouch) => EYE_HEIGHT - CROUCH_DROP * crouch

const distance = (a, b, at = 0) => Math.hypot(a[at] - b[at], a[at + 1] - b[at + 1], a[at + 2] - b[at + 2])

export function createSession(game) {
  function alloc(bytes) {
    const pointer = game.blood_alloc(bytes, 16) >>> 0
    if (!pointer) throw Error('out of WebAssembly memory')
    return pointer
  }
  // Never kept: a view goes stale if WebAssembly memory grows.
  const floats = (pointer, length) => new Float32Array(game.memory.buffer, pointer, length)

  const fighter = alloc(game.fps_fighter_size())
  const recordAt = alloc(PLAYER_FLOATS * 4)
  const playersAt = alloc(PLAYERS * PLAYER_FLOATS * 4)
  const targetsAt = alloc(TARGETS * TARGET_FLOATS * 4)
  const eventAt = alloc(EVENT_FLOATS * 4)

  // Lets the server drop this tab's old connection when it rejoins. Kept over a reload, which would else undo being removed.
  let id = Math.random().toString(36).slice(2)
  try {
    id = sessionStorage.getItem(ID_KEY) || id
    sessionStorage.setItem(ID_KEY, id)
  } catch {} // then it is a new one each time
  let socket = null
  let orbit = 0
  let slot, roster, rosterKey
  let match, teams // what the server said about the match, and everybody's team by slot
  let snapshots, corrected // the snapshot my prediction last started from
  let clock, shownTick // server tick minus local time, and the tick the others are shown at
  let silence
  let state, previous, error // my predicted record, my pose one step earlier, the correction still to hide
  let aboard, shown // whether the train carries me, and where I was drawn last
  let stair // how far the eye still is from where the feet's last steps on stairs put it
  let yaw, pitch
  let born // where I look after a respawn the prediction does not know of yet
  let pending, stepsSent // steps the server has not handled yet
  let time, latched
  let gone // bodies I killed that the delayed world still shows alive: index -> tick of their death

  function reset() {
    slot = -1
    roster = []
    rosterKey = ''
    match = null
    teams = new Int8Array(PLAYERS).fill(-1)
    snapshots = []
    corrected = null
    clock = null
    shownTick = 0
    silence = 0
    state = new Float32Array(PLAYER_FLOATS)
    previous = [0, 0, 0, 0]
    error = [0, 0, 0, 0]
    aboard = false
    shown = [NaN, NaN, NaN]
    stair = 0
    yaw = pitch = 0
    born = null
    pending = []
    stepsSent = 0
    time = 0
    latched = 0
    gone = new Map()
  }
  reset()

  const localTicks = () => performance.now() * TICKS_PER_SECOND / 1000
  const isAlive = () => state[10] > 0

  function readState() {
    game.fps_fighter_get(fighter, recordAt, PLAYER_FLOATS)
    state = floats(recordAt, PLAYER_FLOATS).slice()
    aboard = game.fps_aboard(fighter) === 1
  }

  const tellMatch = () => session.onMatch({ ...match, slot, isHost: match.host === slot })

  function receive(data) {
    silence = 0
    if (typeof data === 'string') {
      const message = JSON.parse(data)
      if ('chat' in message) {
        const name = roster.find(([owner]) => owner === message.slot)?.[1] ?? ''
        session.onChat({ slot: message.slot, name, text: message.chat, self: message.slot === slot })
        return
      }
      slot = message.slot ?? slot
      roster = message.roster
      match = message.match
      teams = new Int8Array(PLAYERS).fill(-1)
      for (const [owner, , team] of roster) teams[owner] = team
      if (snapshots.length) tellMatch()
      return
    }
    const snapshot = decode(data)
    for (const [kind, x, , z, , , , , , victim] of snapshot.events) {
      // Like Match.spawn. My record may not have this look any more: steps on their way had the old one.
      if (kind === SPAWN && victim === slot) born = Math.atan2(x, z)
    }
    snapshots.push(snapshot)
    if (snapshots.length === 1) tellMatch() // only now it has worked
    if (snapshots.length > MAX_SNAPSHOTS) snapshots.shift()
    // The average arrival sets the clock; late packets hardly move it.
    const sample = snapshot.tick - localTicks()
    if (clock === null || Math.abs(sample - clock) > TICKS_PER_SECOND) clock = sample
    else clock += (sample - clock) * 0.03
  }

  /** By choice: nobody is told. */
  function leave() {
    const old = socket
    socket = null
    old?.close()
    reset()
  }

  function lose(message) {
    leave()
    session.onLeave(message)
  }

  function join(name, match = 'ffa', rules) {
    socket?.close()
    reset()
    return new Promise((resolve, reject) => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
      const ws = new WebSocket(`${scheme}://${location.host}/ws`)
      ws.binaryType = 'arraybuffer'
      socket = ws
      const timer = setTimeout(() => ws.close(), JOIN_MS)
      ws.onopen = () => ws.send(JSON.stringify({ name: String(name).slice(0, 32), id, version: VERSION, match, rules }))
      ws.onmessage = ({ data }) => {
        if (socket !== ws) return
        receive(data)
        if (snapshots.length) {
          clearTimeout(timer)
          resolve()
        }
      }
      ws.onclose = ({ reason }) => {
        clearTimeout(timer)
        const joined = snapshots.length > 0
        if (socket !== ws) return reject(Error('cancelled'))
        if (joined) return lose(reason || 'connection lost')
        socket = null
        reset()
        reject(Error(reason || 'cannot reach the server'))
      }
    })
  }

  function tell(message) {
    if (snapshots.length) socket.send(JSON.stringify(message))
  }
  const chat = (text) => tell({ chat: String(text).slice(0, MAX_CHAT) })
  const setRules = (rules) => tell({ rules })
  const kick = (slot) => tell({ kick: slot })
  const setTeam = (team) => tell({ team })

  function look(right, up) {
    if (!isAlive() || !Number.isFinite(right + up)) return
    yaw -= right
    yaw -= Math.floor(yaw / TAU) * TAU
    pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch + up))
  }

  /** Restarts from the server's record of me and repeats the steps it has not handled yet. */
  function correct(snapshot) {
    corrected = snapshot
    pending.splice(0, pending.length - (stepsSent - snapshot.handled))
    const before = state
    const wasAboard = aboard
    floats(recordAt, PLAYER_FLOATS).set(snapshot.me)
    game.fps_fighter_set(fighter, recordAt, PLAYER_FLOATS)
    for (const step of pending) game.fps_step(fighter, step.keys, step.yaw, step.pitch, step.train)
    readState()

    // A new match or team also respawns the living, and then the deaths may stay the same.
    const sameLife = before[10] > 0 && isAlive() && before[13] === state[13] && born === null
    if (isAlive() && !sameLife) {
      yaw = born ?? state[6]
      yaw -= Math.floor(yaw / TAU) * TAU
      pitch = born === null ? state[7] : 0
    }
    born = null
    if (sameLife && state[PLANE] > 0 && !before[PLANE]) {
      yaw = PLANE_YAW
      pitch = 0
    }
    if (sameLife && distance(before, state) < TELEPORT) {
      const [from, to] = [poseOf(before, wasAboard), poseOf(state, wasAboard)]
      previous = previous.map((value, i) => value + to[i] - from[i])
      error = error.map((value, i) => value + from[i] - to[i])
      const { axis, front } = onTrack(state[TRAIN])
      if (aboard !== wasAboard) previous[axis] += (aboard ? -1 : 1) * front
    } else {
      previous = poseOf(state, aboard)
      shown = [NaN, NaN, NaN]
      error = [0, 0, 0, 0]
      stair = 0
    }
  }

  /** Everyone and everything as it was at `shownTick`. */
  function interpolate() {
    const [a, b = a] = snapshots
    const t = b === a ? 0 : Math.max(0, shownTick - a.tick) / (b.tick - a.tick)
    const players = a.players.slice()
    for (let at = 0; at < players.length; at += PLAYER_FLOATS) {
      if (!(players[at + 10] > 0 && b.players[at + 10] > 0) || distance(a.players, b.players, at) > TELEPORT) continue
      for (const i of [0, 1, 2, 3, 4, 5, 7, 14, 16]) players[at + i] = lerp(a.players[at + i], b.players[at + i], t)
      players[at + 6] = lerpAngle(a.players[at + 6], b.players[at + 6], t)
    }
    const targets = a.targets.slice()
    for (let at = 0; at < targets.length; at += TARGET_FLOATS) {
      if (!(targets[at + 5] && b.targets[at + 5]) || distance(a.targets, b.targets, at) > TELEPORT) continue
      for (const i of [0, 1, 2, 6, 7]) targets[at + i] = lerp(a.targets[at + i], b.targets[at + i], t)
    }
    for (const [i, tick] of gone) {
      if (a.tick >= tick) gone.delete(i)
      else if (i < PLAYERS) players[i * PLAYER_FLOATS + 10] = 0
      else targets.fill(0, (i - PLAYERS) * TARGET_FLOATS + 4, (i - PLAYERS) * TARGET_FLOATS + 6)
    }
    return { players, targets }
  }

  /** Takes the events that are due: what I did or what happened to me at once, the rest when the world gets there. */
  function takeEvents() {
    const due = []
    for (const snapshot of snapshots) {
      snapshot.events = snapshot.events.filter((event) => {
        const kind = event[0]
        const mine = event[8] === slot
        if (mine && kind <= 2) return false
        if (!mine && event[9] !== slot && snapshot.tick > shownTick) return true
        if (mine) event[10] = 1
        if (mine && kind === 4) gone.set(PLAYERS + event[7], snapshot.tick)
        if (mine && kind === 7) gone.set(event[9], snapshot.tick)
        due.push(event)
        return false
      })
    }
    return due
  }

  // The newest snapshot knows of every hit on the button up to the tick that is shown.
  const trainAt = (tick) => game.fps_train(tick, ...snapshots.at(-1).rush)

  function isRushing() {
    const [from, until] = snapshots.at(-1).rush
    return shownTick >= from && shownTick < until
  }

  /** What my shot looks like before the server has judged it. */
  function guessShot({ players, targets }) {
    const bodies = floats(playersAt, players.length)
    bodies.set(players)
    // Shots pass through whoever they may not hurt. Whether it is over counts when the server gets them, so the newest is closest.
    const { over } = snapshots.at(-1).score
    const spared = (owner) => over || match.rules.teams && !match.rules.friendly && teams[owner] === teams[slot]
    for (let owner = 0; owner < PLAYERS; owner++) {
      if (spared(owner)) bodies[owner * PLAYER_FLOATS + 10] = 0
    }
    floats(targetsAt, targets.length).set(targets)
    game.fps_trace(state[0], state[1] + eyeHeight(state[16]), state[2], state[6], state[7], state[19], slot,
      playersAt, players.length, targetsAt, targets.length, trainAt(shownTick), eventAt, EVENT_FLOATS)
    const event = new Float32Array(EVENT_FLOATS + 1)
    event.set(floats(eventAt, EVENT_FLOATS))
    if (event[0] > 2) event[0] = 9
    return event
  }

  /** Makes the steps that are due, sends them and returns my shots. */
  function runSteps(keys, seconds, world) {
    const shots = []
    const steps = []
    const train = trainAt(shownTick)
    if (isAlive()) latched |= keys & (JUMP | FIRE | RELOAD)
    else keys = latched = 0
    time = Math.min(time + seconds, MAX_FRAME)
    while (time >= STEP) {
      time -= STEP
      // The train goes from one track to the other out in the fog, and I turn with it.
      const turns = aboard && isAlive() && onTrack(train).turned !== onTrack(state[TRAIN]).turned
      if (turns) {
        yaw += onTrack(train).turned ? -Math.PI / 2 : Math.PI / 2
        yaw -= Math.floor(yaw / TAU) * TAU
      }
      // Dead players send no look, so the one they respawn with survives.
      const step = { keys: keys | latched, yaw: isAlive() ? yaw : NaN, pitch: isAlive() ? pitch : NaN, train }
      latched = 0
      steps.push(step)
      const before = state
      const walking = state[8] === 1
      const fired = game.fps_step(fighter, step.keys, step.yaw, step.pitch, step.train)
      readState()
      previous = poseOf(turns ? state : before, aboard)
      if (turns) {
        error = [0, 0, 0, 0]
        shown = [NaN, NaN, NaN]
      }
      const rise = state[1] - previous[1]
      // Landing on a stair can also lift the feet.
      if (state[8] === 1 && (rise > 0 || walking && rise)) {
        // The eye glides over stairs instead of jerking up each one.
        previous[1] = state[1]
        stair = Math.max(-STEP_HEIGHT, Math.min(STEP_HEIGHT, stair - rise))
      }
      if (fired) shots.push(guessShot(world))
    }
    if (steps.length) {
      const message = new DataView(new ArrayBuffer(INPUT_HEADER + steps.length * STEP_BYTES))
      message.setFloat64(0, shownTick, true)
      steps.forEach((step, i) => {
        const at = INPUT_HEADER + i * STEP_BYTES
        message.setUint16(at, step.keys, true)
        message.setFloat32(at + 2, step.yaw, true)
        message.setFloat32(at + 6, step.pitch, true)
      })
      socket.send(message)
      pending.push(...steps)
      stepsSent += steps.length
    }
    return shots
  }

  function updateRoster({ players }) {
    const list = roster.map(([owner, name, team]) => ({
      slot: owner,
      name,
      team,
      host: owner === match.host,
      kills: players[owner * PLAYER_FLOATS + 12],
      deaths: players[owner * PLAYER_FLOATS + 13],
      self: owner === slot,
    })).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
    const key = JSON.stringify(list)
    if (key === rosterKey) return
    rosterKey = key
    session.onRoster(list)
  }

  /** Before joining: the camera circles the arena, looking at its centre. */
  function orbitFrame(seconds) {
    orbit = (orbit + Math.min(seconds, MAX_FRAME) * 0.04) % TAU
    const view = new Float32Array(18)
    view.set([Math.sin(orbit) * 32, 9, Math.cos(orbit) * 32, orbit, -0.2])
    return {
      slot: -1,
      view,
      players: new Float32Array(PLAYERS * PLAYER_FLOATS),
      targets: new Float32Array(TARGETS * TARGET_FLOATS),
      pickups: new Float32Array(PICKUPS * PICKUP_FLOATS),
      plane: false,
      train: NaN,
      rushing: false,
      aboard: false,
      match: null,
      events: [],
    }
  }

  function update(keys, seconds) {
    if (!(seconds > 0)) seconds = 0
    if (!snapshots.length) return orbitFrame(seconds)
    silence += Math.min(seconds, MAX_FRAME)
    if (silence > SILENCE_SECONDS) {
      lose('connection lost')
      return orbitFrame(seconds)
    }

    const latest = snapshots.at(-1)
    // After a long gap (a background tab) nobody wants all the noise that was missed.
    if (seconds > 1) for (const snapshot of snapshots) snapshot.events = []
    const wasAboard = aboard
    if (latest !== corrected) correct(latest)
    updateRoster(latest)

    shownTick = Math.max(shownTick, snapshots[0].tick, Math.min(localTicks() + clock - DELAY_TICKS, latest.tick))
    const events = takeEvents()
    while (snapshots[1]?.tick <= shownTick) snapshots.shift()
    const world = interpolate()
    events.push(...runSteps(keys, seconds, world))

    // Where its front is. The server moves passengers, kills and stops shots with the one that is shown.
    let train = trainAt(shownTick)
    // Aboard, it changes track with my next step and not before me.
    if (aboard && onTrack(train).turned !== onTrack(state[TRAIN]).turned) train = state[TRAIN]
    const now = poseOf(state, aboard)
    const { axis, front } = onTrack(aboard ? train : state[TRAIN])
    const place = () => previous.map((from, i) => lerp(from, now[i], time / STEP) + error[i] + (aboard && i === axis ? front : 0))
    // Steps lag a little behind the train that is drawn: glide over that when it takes me up or lets me go.
    const lag = shown[axis] - place()[axis]
    if (aboard !== wasAboard && Math.abs(lag) < TELEPORT) error[axis] += lag
    const [x, y, z, crouch] = place()
    shown = [x, y, z]
    error = error.map((e) => e * Math.exp(-SMOOTHING * seconds))
    stair *= Math.exp(-STAIR_SMOOTHING * seconds)
    const mine = slot * PLAYER_FLOATS
    world.players.set(state, mine)
    world.players.set([x, y, z], mine)
    world.players[mine + 6] = yaw
    world.players[mine + 7] = pitch
    world.players[mine + 16] = crouch
    return {
      slot,
      view: Float32Array.of(
        x, y + stair + eyeHeight(crouch), z, yaw, pitch, Math.hypot(state[3], state[5]),
        state[8], state[12], state[13], state[10], isAlive() ? 1 : 0, state[11], crouch, state[17], state[18],
        state[19], Math.max(state[9], 0), Math.max(state[PLANE], 0),
      ),
      ...world,
      // The shown snapshot, so a rifle goes when the delayed figure reaches it.
      pickups: snapshots[0].pickups,
      plane: snapshots[0].plane,
      train,
      rushing: isRushing(),
      aboard,
      match: { ...match, ...snapshots[0].score, teams },
      events,
    }
  }

  const session = {
    join, leave, look, chat, setRules, kick, setTeam, update,
    onRoster() {}, onMatch() {}, onChat() {}, onLeave() {},
  }
  return session
}
