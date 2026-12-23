// The game server: serves web/ and runs the one match everybody plays in.
// Usage: bun server/server.js [port]. The wire format is described in web/net.js.

import { resolve, sep } from 'node:path'
import {
  EVENT_BYTES, EVENT_FLOATS, INPUT_HEADER, PLAYERS, PLAYER_BYTES, PLAYER_FLOATS, SCALE, STEP_BYTES,
  TARGETS, TARGET_BYTES, TARGET_FLOATS, TICKS_PER_SECOND,
} from '../web/net.js'

const ROOT = resolve(import.meta.dir, '../web')
const TICK_MS = 1000 / TICKS_PER_SECOND
const TICKS_PER_SNAPSHOT = 2
const MAX_EVENTS = 128
const MAX_SOCKETS = 2 * PLAYERS
const MAX_NAME = 16
const MAX_CHAT = 120
const CHAT_BURST = 4
/** Bytes; 120 of the longest emoji fit. */
const MAX_PAYLOAD = 8192
const JOIN_MS = 5000
const IDLE_TICKS = 60 * TICKS_PER_SECOND
/** Steps a player can be behind and still catch up; anything older is skipped. */
const BURST = 15
/** With more steps than this waiting, two run per tick. */
const QUEUE_HIGH = 6
const MAX_MESSAGE_STEPS = 8
const MESSAGES_PER_SECOND = 200
const MESSAGE_BURST = 1200
/** Unsent bytes at which a slow connection misses snapshots. */
const MAX_BUFFERED = 32768

const { instance } = await WebAssembly.instantiate(await Bun.file(`${ROOT}/game.wasm`).arrayBuffer(), {})
const game = instance.exports
game.__wasm_call_ctors?.()

function alloc(bytes) {
  const pointer = game.blood_alloc(bytes, 16) >>> 0
  if (!pointer) throw Error('out of WebAssembly memory')
  return pointer
}
// Never kept: a view goes stale if WebAssembly memory grows.
const floats = (pointer, length) => new Float32Array(game.memory.buffer, pointer, length)

const match = alloc(game.fps_match_size())
const playersAt = alloc(PLAYERS * PLAYER_FLOATS * 4)
const targetsAt = alloc(TARGETS * TARGET_FLOATS * 4)
const eventsAt = alloc(MAX_EVENTS * EVENT_FLOATS * 4)
game.fps_match_start(match, crypto.getRandomValues(new Uint32Array(1))[0])

/** By slot: { ws, slot, name, id, queue, handled, credit, spare, idle, silent, chats, chatTick }. */
const players = Array(PLAYERS).fill(null)
let ticks = 0
let eventCount = 0 // since the last snapshot

// Players

const segmenter = new Intl.Segmenter()

/** Cuts to `max` visible characters. */
function cut(text, max) {
  return Array.from(segmenter.segment(text), ({ segment }) => segment).slice(0, max).join('').trim()
}

/** Strips what is invisible or reorders text, except inside emoji. Returns '' if nothing readable is left. */
function clean(text, max) {
  const visible = text.replace(/\s+/gu, ' ')
    .replace(/(\p{RGI_Emoji})|[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gv, '$1')
    .replace(/(\p{M}{4})\p{M}+/gu, '$1') // no towers of accents
  return cut(visible.replace(/ +/g, ' ').trim(), max)
}

function uniqueName(name) {
  const taken = new Set(players.map((p) => p?.name.toLowerCase()))
  let unique = name
  for (let n = 2; taken.has(unique.toLowerCase()); n++) {
    unique = `${cut(name, MAX_NAME - ` ${n}`.length)} ${n}`
  }
  return unique
}

function sendRoster(joined) {
  const roster = players.filter(Boolean).map((p) => [p.slot, p.name])
  const message = JSON.stringify({ roster })
  for (const p of players) p?.ws.send(p === joined ? JSON.stringify({ slot: p.slot, roster }) : message)
}

function join(ws, text) {
  let message
  try { message = JSON.parse(text) } catch {}
  if (typeof message?.name !== 'string') return ws.close(4000, 'bad message')
  const name = clean(message.name, MAX_NAME)
  if (!name) return ws.close(4000, 'bad name')
  // The same page again: its old connection is dead, even if nobody noticed yet.
  const old = message.id && players.find((p) => p?.id === message.id)
  if (old) kick(old, 'joined again')
  const slot = players.indexOf(null)
  if (slot < 0) return ws.close(4000, 'server full')

  clearTimeout(ws.data.timer)
  const player = {
    ws, slot, name: uniqueName(name), id: message.id,
    queue: [], handled: 0, credit: BURST, spare: BURST, idle: 0, silent: 0,
    chats: CHAT_BURST, chatTick: ticks,
  }
  ws.data.player = players[slot] = player
  game.fps_match_join(match, slot)
  console.log(`${player.name} joined, ${players.filter(Boolean).length} playing`)
  sendRoster(player)
}

function leave(player) {
  if (players[player.slot] !== player) return
  players[player.slot] = null
  game.fps_match_leave(match, player.slot)
  console.log(`${player.name} left, ${players.filter(Boolean).length} playing`)
  sendRoster()
}

function kick(player, reason) {
  leave(player)
  player.ws.close(4000, reason)
}

/** Passes a chat message on; false if it is malformed. */
function chat(player, data) {
  player.chats = Math.min(CHAT_BURST, player.chats + (ticks - player.chatTick) / TICKS_PER_SECOND)
  player.chatTick = ticks
  if (player.chats < 1) return true
  player.chats--
  let message
  try { message = JSON.parse(data) } catch {}
  if (typeof message?.chat !== 'string') return false
  const text = clean(message.chat, MAX_CHAT)
  if (!text) return true
  const echo = JSON.stringify({ chat: text, slot: player.slot })
  for (const p of players) if (p && p.ws.getBufferedAmount() <= MAX_BUFFERED) p.ws.send(echo)
  return true
}

// Input

/** Queues the steps of one message; false if it is malformed. */
function receive(player, data) {
  const steps = (data.length - INPUT_HEADER) / STEP_BYTES
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_MESSAGE_STEPS) return false
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const shownTick = view.getFloat64(0, true)
  for (let at = INPUT_HEADER; at < data.length; at += STEP_BYTES) {
    player.queue.push({
      keys: view.getUint8(at), yaw: view.getFloat32(at + 1, true), pitch: view.getFloat32(at + 5, true), shownTick,
    })
  }
  const late = player.queue.splice(0, player.queue.length - BURST)
  player.handled += late.length
  player.silent = 0
  return true
}

/**
 * Normally one step per tick. The queue absorbs network jitter; a tick without a step is made up for later,
 * but credit keeps everyone at real time.
 */
function runInput(player) {
  const { queue, slot } = player
  player.credit = Math.min(player.credit + 1, BURST)
  player.spare = Math.min(player.spare, queue.length - 1)
  let steps = queue.length > QUEUE_HIGH ? 2 : 1
  if (ticks % TICKS_PER_SECOND === 0) {
    // Never needed that many in the last second: shorten the queue.
    if (player.spare > 1) steps = 2
    player.spare = BURST
  }
  player.idle = queue.length ? 0 : player.idle + 1
  for (; steps > 0 && player.credit > 0 && queue.length; steps--) {
    const step = queue.shift()
    player.credit--
    player.handled++
    game.fps_match_input(match, slot, step.keys, step.yaw, step.pitch, (ticks - step.shownTick) / TICKS_PER_SECOND)
  }
  if (player.idle > BURST) {
    player.credit--
    game.fps_match_input(match, slot, 0, NaN, NaN, 0)
  }
  if (++player.silent > IDLE_TICKS) kick(player, 'you were away too long')
}

// Snapshots

const HEADER = 8 + PLAYER_FLOATS * 4
const snapshot = new DataView(new ArrayBuffer(
  HEADER + 1 + PLAYERS * PLAYER_BYTES + TARGETS * TARGET_BYTES + 1 + MAX_EVENTS * EVENT_BYTES,
))

function broadcast() {
  game.fps_match_players(match, playersAt, PLAYERS * PLAYER_FLOATS)
  game.fps_match_targets(match, targetsAt, TARGETS * TARGET_FLOATS)
  const records = floats(playersAt, PLAYERS * PLAYER_FLOATS)
  const targets = floats(targetsAt, TARGETS * TARGET_FLOATS)
  const events = floats(eventsAt, eventCount * EVENT_FLOATS)

  let at = HEADER
  const u8 = (value) => snapshot.setUint8(at++, Math.round(value))
  const i8 = (value) => snapshot.setInt8(at++, Math.round(value))
  const u16 = (value) => snapshot.setUint16((at += 2) - 2, Math.round(value), true)
  const i16 = (value) => snapshot.setInt16((at += 2) - 2, Math.round(value), true)
  const f32 = (value) => snapshot.setFloat32((at += 4) - 4, value, true)

  u8(players.filter(Boolean).length)
  for (const player of players) {
    if (!player) continue
    const r = records.subarray(player.slot * PLAYER_FLOATS)
    u8(player.slot)
    for (let i = 0; i < 3; i++) i16(r[i] * SCALE.metres)
    for (let i = 3; i < 6; i++) i8(r[i] * SCALE.speed)
    u16(r[6] * SCALE.yaw)
    i16(r[7] * SCALE.pitch)
    u8(r[8])
    u8(r[10])
    u16(r[12])
    u16(r[13])
    u8(r[14] * SCALE.flash)
    u8(r[16] * SCALE.crouch)
  }
  for (let i = 0; i < TARGETS; i++) {
    const t = targets.subarray(i * TARGET_FLOATS)
    for (let j = 0; j < 3; j++) i16(t[j] * SCALE.metres)
    u8(t[3] * SCALE.radius)
    u8(t[4])
    u8(t[6] * SCALE.flash)
    u16(Math.min(t[7] * SCALE.age, 65535))
  }
  u8(eventCount)
  for (let i = 0; i < eventCount; i++) {
    const e = events.subarray(i * EVENT_FLOATS)
    u8(e[0])
    for (let j = 1; j < 4; j++) f32(e[j])
    for (let j = 4; j < 7; j++) i8(e[j] * SCALE.normal)
    for (let j = 7; j < 10; j++) i8(e[j])
  }

  eventCount = 0

  // Only the header differs between players.
  const message = new Uint8Array(snapshot.buffer, 0, at)
  snapshot.setUint32(0, ticks, true)
  for (const player of players) {
    if (!player || player.ws.getBufferedAmount() > MAX_BUFFERED) continue
    snapshot.setUint32(4, player.handled, true)
    for (let i = 0; i < PLAYER_FLOATS; i++) {
      snapshot.setFloat32(8 + i * 4, records[player.slot * PLAYER_FLOATS + i], true)
    }
    player.ws.send(message)
  }
}

// The loop

function tick() {
  for (const player of players) if (player) runInput(player)
  game.fps_match_tick(match)
  ticks++
  const taken = eventCount * EVENT_FLOATS
  eventCount += game.fps_match_events(match, eventsAt + taken * 4, MAX_EVENTS * EVENT_FLOATS - taken)
  if (ticks % TICKS_PER_SNAPSHOT === 0) broadcast()
}

let nextTick = performance.now()
function loop() {
  const now = performance.now()
  // After a long pause (the machine slept) the match goes on from here.
  if (now - nextTick > BURST * TICK_MS) nextTick = now
  for (; nextTick <= now; nextTick += TICK_MS) tick()
  timer = setTimeout(loop, Math.max(0, nextTick - performance.now()))
}

// Network

async function serveFile(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
  let path
  try { path = resolve(ROOT, `.${decodeURIComponent(new URL(request.url).pathname)}`) } catch {}
  if (path === ROOT) path = `${ROOT}/index.html`
  if (!path?.startsWith(ROOT + sep) || path.includes('\0')) return new Response('not found', { status: 404 })
  const file = Bun.file(path)
  if (!await file.exists()) return new Response('not found', { status: 404 })
  return new Response(file, { headers: { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' } })
}

/** Only pages from this server may connect. A proxy in front has to forward the Host header. */
function isOwnPage(request) {
  try { return new URL(request.headers.get('origin')).host === request.headers.get('host') } catch { return false }
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.argv[2] ?? 8080),
  development: false,
  fetch(request, server) {
    if (new URL(request.url).pathname !== '/ws') return serveFile(request)
    if (!isOwnPage(request)) return new Response('forbidden', { status: 403 })
    if (server.pendingWebSockets >= MAX_SOCKETS) return new Response('too many connections', { status: 503 })
    if (server.upgrade(request, { data: { player: null, allowance: MESSAGE_BURST, last: performance.now() } })) return
    return new Response('this is a WebSocket', { status: 426 })
  },
  websocket: {
    maxPayloadLength: MAX_PAYLOAD,
    open(ws) {
      ws.data.timer = setTimeout(() => ws.close(4000, 'bad message'), JOIN_MS)
    },
    message(ws, data) {
      if (ws.readyState !== WebSocket.OPEN) return
      const { player } = ws.data
      const now = performance.now()
      ws.data.allowance = Math.min(MESSAGE_BURST, ws.data.allowance + (now - ws.data.last) * MESSAGES_PER_SECOND / 1000) - 1
      ws.data.last = now
      if (ws.data.allowance < 0) ws.close(4000, 'too many messages')
      else if (!player && typeof data === 'string') join(ws, data)
      else if (!player || !(typeof data === 'string' ? chat : receive)(player, data)) ws.close(4000, 'bad message')
    },
    close(ws) {
      clearTimeout(ws.data.timer)
      if (ws.data.player) leave(ws.data.player)
    },
  },
})

let timer
loop()
console.log(`blood-fps on http://localhost:${server.port}`)

async function stop() {
  clearTimeout(timer)
  for (const player of players) if (player) kick(player, 'the server stopped')
  // Give the close messages a moment to leave.
  await Bun.sleep(100)
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
