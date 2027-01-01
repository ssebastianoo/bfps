// Short synthesized sounds, one set per game event.

import { onTrack, PLAYER_FLOATS } from './net.js'
import { TRACK_X, TRACK_Z, TRAIN_LENGTH } from './render.js'

const VOLUME = 0.5
const HORN_AT = -105 // where the front of the train is when it blows: about 3 s before the arena
const HORN_PAUSE = 10 // seconds
const SNIPER = 19 // in a player record: more than 0 while holding a sniper
const PLANE = 21 // more than 0 in the plane

export function createAudio() {
  let context, master, noise
  let rumble // of the train, always running, mostly silent
  let drone // of the plane, the same way
  let lastTrain = NaN
  let lastHorn = -Infinity // blown for its button
  let lastMatch = null // as of the last frame: which one, and whether it was over
  let muted = false
  let volume = 1 // of VOLUME, from the settings
  // Sounds made while the browser holds the context back would all play at once later.
  const isRunning = () => context?.state === 'running'
  const loudness = () => muted ? 0 : VOLUME * volume

  function create() {
    context = new AudioContext()
    master = context.createGain()
    master.gain.value = loudness()
    const compressor = context.createDynamicsCompressor()
    compressor.threshold.value = -20
    compressor.ratio.value = 6
    master.connect(compressor).connect(context.destination)

    noise = context.createBuffer(1, context.sampleRate / 5, context.sampleRate)
    const samples = noise.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
  }

  function createRumble() {
    const source = context.createBufferSource()
    source.buffer = noise
    source.loop = true
    source.playbackRate.value = 0.45 // the loop is short enough to hear, like wheels over joints
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 260
    const gain = context.createGain()
    gain.gain.value = 0
    const panner = context.createStereoPanner()
    source.connect(filter).connect(gain).connect(panner).connect(master)
    source.start()
    return { gain: gain.gain, pan: panner.pan }
  }

  function createDrone() {
    const engine = context.createOscillator()
    engine.type = 'sawtooth'
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 420
    const gain = context.createGain()
    gain.gain.value = 0
    const panner = context.createStereoPanner()
    engine.connect(filter).connect(gain).connect(panner).connect(master)
    engine.start()
    return { pitch: engine.frequency, gain: gain.gain, pan: panner.pan }
  }

  function horn(output) {
    for (const pitch of [277, 349, 440]) {
      tone(output, 'sawtooth', pitch, pitch * 0.985, 0.16, 0.5, 0.05)
      setTimeout(() => { if (isRunning()) tone(output, 'sawtooth', pitch, pitch * 0.97, 0.16, 1.5, 0.05) }, 600)
    }
  }

  // One after the other, "gap" seconds apart.
  function notes(type, pitches, gap, volume, seconds) {
    pitches.forEach((pitch, i) => {
      const note = () => { if (isRunning()) tone(master, type, pitch, pitch * 0.99, volume, seconds, 0.01) }
      if (i === 0) note()
      else setTimeout(note, i * gap * 1000)
    })
  }

  // Plays a source through a gain that rises for "attack" seconds and then dies away.
  function play(output, source, volume, attack, seconds, filter) {
    const now = context.currentTime
    const gain = context.createGain()
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(volume, now + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds)
    if (filter) source.connect(filter).connect(gain)
    else source.connect(gain)
    gain.connect(output)
    source.start(now)
    source.stop(now + seconds)
  }

  function tone(output, type, from, to, volume, seconds, attack = 0.002) {
    const oscillator = context.createOscillator()
    oscillator.type = type
    oscillator.frequency.setValueAtTime(from, context.currentTime)
    oscillator.frequency.exponentialRampToValueAtTime(to, context.currentTime + seconds)
    play(output, oscillator, volume, attack, seconds)
  }

  function hiss(output, from, to, volume, seconds) {
    const source = context.createBufferSource()
    source.buffer = noise
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(from, context.currentTime)
    filter.frequency.exponentialRampToValueAtTime(to, context.currentTime + seconds)
    play(output, source, volume, 0.002, seconds, filter)
  }

  // An output that sounds as if it were at this point: quieter with distance, panned left or right.
  function placed(x, z, view) {
    const dx = x - view[0]
    const dz = z - view[2]
    const distance = Math.hypot(dx, dz)
    const gain = context.createGain()
    gain.gain.value = 0.7 / (1 + distance / 10)
    const panner = context.createStereoPanner()
    const right = dx * Math.cos(view[3]) - dz * Math.sin(view[3])
    panner.pan.value = 0.8 * right / Math.max(distance, 1)
    gain.connect(panner).connect(master)
    return gain
  }

  function shot(output) {
    const pitch = 0.94 + Math.random() * 0.12
    hiss(output, 2200 * pitch, 250, 0.3, 0.09)
    tone(output, 'sine', 170 * pitch, 55, 0.4, 0.1)
  }

  // A sniper: louder, lower and longer, with a tail.
  function heavyShot(output) {
    const pitch = 0.94 + Math.random() * 0.12
    hiss(output, 3200 * pitch, 120, 0.5, 0.32)
    tone(output, 'sine', 120 * pitch, 32, 0.7, 0.28)
    tone(output, 'triangle', 420 * pitch, 90, 0.18, 0.12)
  }

  function burst(output) {
    tone(output, 'triangle', 620, 110, 0.4, 0.26)
    hiss(output, 1400, 120, 0.35, 0.18)
  }

  function hitPlayer() {
    tone(master, 'triangle', 1500, 1100, 0.2, 0.05)
    tone(master, 'sine', 420, 240, 0.35, 0.07)
  }

  function killPlayer() {
    burst(master)
    tone(master, 'triangle', 1480, 1470, 0.16, 0.3)
    tone(master, 'triangle', 990, 980, 0.16, 0.3)
  }

  function hurt() {
    tone(master, 'sine', 150, 60, 0.6, 0.18)
    hiss(master, 700, 150, 0.35, 0.12)
  }

  function die() {
    tone(master, 'triangle', 330, 40, 0.55, 0.8)
    hiss(master, 600, 80, 0.4, 0.19)
  }

  return {
    // Browsers only allow sound after a click or key press.
    start() {
      if (!context) create()
      context.resume()
    },
    // iOS interrupts the sound of pages in the background, and may refuse to go on.
    resume() {
      if (context && !isRunning()) context.resume().catch(() => {})
    },
    onEvent(event, { slot, view, players }) {
      if (!isRunning()) return
      const [kind, x, , z] = event
      const shooter = event[8]
      const victim = event[9]
      if (kind === 5) tone(placed(x, z, view), 'sine', 220, 330, 0.05, 0.35, 0.12)
      if (kind === 8 && victim === slot) tone(master, 'sine', 220, 330, 0.08, 0.35, 0.12)
      if (kind === 12) {
        if (victim === slot) tone(master, 'triangle', 900, 1300, 0.2, 0.06)
        // The first hit, but not after every reload.
        if (event[7] === 0 && context.currentTime > lastHorn + HORN_PAUSE) {
          lastHorn = context.currentTime
          horn(placed(x, z, view))
        }
        return
      }
      if (kind === 10) {
        // A bolt worked: only for me, who took it.
        if (victim === slot) {
          tone(master, 'triangle', 520, 300, 0.2, 0.06)
          hiss(master, 2600, 700, 0.2, 0.08)
          tone(master, 'triangle', 820, 640, 0.2, 0.18, 0.1) // rises late: the second click
        }
        return
      }
      // The train's work, or a plane crash.
      if (kind === 7 && shooter < 0) {
        if (victim === slot) die()
        else burst(placed(x, z, view))
      }
      if (shooter < 0) return

      if (shooter === slot) {
        // The shot itself is heard at once, what it hit when the server confirms it.
        if (event[10] !== 1) (view[15] > 0 ? heavyShot : shot)(master)
        else if (kind === 3) tone(master, 'triangle', 1150, 850, 0.22, 0.06)
        else if (kind === 4) burst(master)
        else if (kind === 6) hitPlayer()
        else if (kind === 7) killPlayer()
        return
      }
      const at = shooter * PLAYER_FLOATS
      const sound = players[at + SNIPER] > 0 ? heavyShot : shot
      sound(placed(players[at], players[at + 2], view))
      if (kind === 6 && victim === slot) hurt()
      else if (kind === 7 && victim === slot) die()
      else if (kind === 4 || kind === 7) burst(placed(x, z, view))
    },
    // Every frame: the train rumbles from its nearest point, and blows its horn before it comes.
    train({ train: where, view, aboard }) {
      const { turned, front: train } = onTrack(where)
      const came = lastTrain < HORN_AT && train >= HORN_AT && train < HORN_AT + 30
      lastTrain = train
      if (!isRunning()) return
      rumble ??= createRumble()
      const near = Math.max(train - TRAIN_LENGTH, Math.min(train, view[turned ? 2 : 0]))
      const [dx, dz] = turned ? [TRACK_X - view[0], near - view[2]] : [near - view[0], TRACK_Z - view[2]]
      const distance = Math.hypot(dx, dz)
      const loud = distance < 150 ? (aboard ? 0.35 : 1) / (1 + (distance / 12) ** 2) : 0
      rumble.gain.setTargetAtTime(loud, context.currentTime, 0.05)
      rumble.pan.setTargetAtTime(distance < 150 ? 0.8 * (dx * Math.cos(view[3]) - dz * Math.sin(view[3])) / Math.max(distance, 3) : 0, context.currentTime, 0.05)
      // From the edge of the arena, or nobody would hear it.
      const edge = Math.max(-60, Math.min(view[turned ? 2 : 0], -20))
      if (came) horn(turned ? placed(TRACK_X, edge, view) : placed(edge, TRACK_Z, view))
    },
    // Every frame: the engine of whoever flies the plane, higher the faster it goes.
    plane({ players, view, slot }) {
      if (!isRunning()) return
      drone ??= createDrone()
      let [loud, pan] = [0, 0]
      for (let at = 0; at < players.length; at += PLAYER_FLOATS) {
        if (!(players[at + PLANE] > 0 && players[at + 10] > 0)) continue
        const [dx, dz] = [players[at] - view[0], players[at + 2] - view[2]]
        const distance = Math.hypot(dx, players[at + 1] - view[1], dz)
        const own = at === slot * PLAYER_FLOATS
        loud = own ? 0.12 : 0.4 / (1 + (distance / 15) ** 2)
        pan = own ? 0 : 0.8 * (dx * Math.cos(view[3]) - dz * Math.sin(view[3])) / Math.max(distance, 3)
        drone.pitch.setTargetAtTime(55 + 3 * Math.hypot(...players.subarray(at + 3, at + 6)), context.currentTime, 0.1)
      }
      drone.gain.setTargetAtTime(loud, context.currentTime, 0.08)
      drone.pan.setTargetAtTime(pan, context.currentTime, 0.05)
    },
    // Every frame: whether a match has ended or the next one has begun since the last, in the same one joined.
    match({ match, slot }) {
      const last = lastMatch
      lastMatch = match && { code: match.code, mode: match.mode, over: match.over }
      if (!isRunning() || !last || !match || last.code !== match.code || last.mode !== match.mode) return
      if (!last.over && match.over) {
        const mine = match.rules.teams ? match.teams[slot] : slot
        hiss(master, 900, 120, 0.3, 0.19)
        if (match.winner < 0) notes('triangle', [330, 330], 0.2, 0.22, 0.5) // a tie
        else if (match.winner === mine) notes('triangle', [440, 554, 659, 880], 0.13, 0.24, 0.6)
        else notes('triangle', [330, 262, 196], 0.22, 0.26, 0.7)
      } else if (last.over && !match.over) {
        notes('triangle', [587, 880], 0.14, 0.24, 0.35)
        tone(master, 'sine', 150, 60, 0.45, 0.2)
      }
    },
    heal() {
      if (isRunning()) tone(master, 'sine', 440, 880, 0.16, 0.3, 0.06)
    },
    // The magazine comes out, and a new one clicks in.
    reload(starting) {
      if (!isRunning()) return
      hiss(master, starting ? 1800 : 3200, 500, 0.3, 0.05)
      tone(master, 'triangle', starting ? 420 : 700, starting ? 240 : 520, 0.16, 0.05)
    },
    // The sniper's bolt: opened with a low clack and a slide, closed with a sharper, higher one.
    bolt(opening) {
      if (!isRunning()) return
      const pitch = 0.95 + Math.random() * 0.1
      if (opening) {
        tone(master, 'square', 380 * pitch, 160, 0.09, 0.05)
        hiss(master, 3800 * pitch, 900, 0.22, 0.07)
        hiss(master, 1600, 600, 0.08, 0.16) // the slide back
      } else {
        hiss(master, 1400, 2800, 0.07, 0.1) // the slide forward
        tone(master, 'square', 620 * pitch, 300, 0.1, 0.04)
        hiss(master, 5200 * pitch, 1400, 0.26, 0.05)
        tone(master, 'sine', 170, 90, 0.18, 0.08) // seated
      }
    },
    // Fire pressed while the sniper cannot: a small dry click.
    dryFire() {
      if (!isRunning()) return
      tone(master, 'triangle', 2300, 1500, 0.06, 0.025)
      hiss(master, 7000, 3000, 0.05, 0.02)
    },
    // A key press in the chat, a little different every time; deleting sounds lower.
    type(deleting) {
      if (!isRunning()) return
      const pitch = (deleting ? 0.7 : 1) * (0.88 + Math.random() * 0.24)
      hiss(master, 6000 * pitch, 1800, 0.16, 0.025)
      tone(master, 'sine', 300 * pitch, 150, 0.14, 0.04)
    },
    messageSent() {
      if (!isRunning()) return
      hiss(master, 900, 5000, 0.1, 0.12)
      tone(master, 'sine', 520, 1040, 0.14, 0.12, 0.01)
    },
    messageReceived() {
      if (!isRunning()) return
      tone(master, 'sine', 1180, 1170, 0.12, 0.14)
      tone(master, 'sine', 790, 780, 0.12, 0.22, 0.07)
    },
    setMuted(value) {
      muted = value
      master?.gain.setTargetAtTime(loudness(), context.currentTime, 0.01)
    },
    setVolume(value) {
      volume = value
      master?.gain.setTargetAtTime(loudness(), context.currentTime, 0.01)
    },
  }
}
