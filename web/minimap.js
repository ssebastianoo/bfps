// The minimap: the blocks, the tracks and their train, drops and snipers and my team around me
// from above, turned so that ahead is up. Enemies are not on it, on purpose.

import { onTrack, PLAYERS, PLAYER_FLOATS, TARGETS, TARGET_FLOATS, TEAMS } from './net.js'
import { TRACK_X, TRACK_Z, TRAIN_LENGTH } from './render.js'

/** Has to be BOUNDS in src/arena.blood. */
const HALF = 84
/** Pixels per metre of the drawing everything is cut from. */
const DETAIL = 4
/** Metres from the middle to the edge of the map. */
const REACH = 45
/** Each block is six faces of six vertices, after the ground's six. */
const BLOCK_VERTICES = 36
const VERTEX_FLOATS = 10
const WALL = 1.2 // below this a block can be seen over

// Draws every block once, from above, with the boundary.
function drawArena(vertices, vertexCount) {
  const side = 2 * HALF * DETAIL
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const ctx = canvas.getContext('2d')
  ctx.scale(DETAIL, DETAIL)
  ctx.translate(HALF, HALF)
  ctx.strokeStyle = '#8a8a8a'
  ctx.lineWidth = 2 / DETAIL
  ctx.strokeRect(-HALF, -HALF, 2 * HALF, 2 * HALF)
  ctx.strokeStyle = '#3a3a3a'
  for (const side of [-0.9, 0.9]) {
    ctx.beginPath()
    ctx.moveTo(-HALF, TRACK_Z + side)
    ctx.lineTo(HALF, TRACK_Z + side)
    ctx.moveTo(TRACK_X + side, -HALF)
    ctx.lineTo(TRACK_X + side, HALF)
    ctx.stroke()
  }
  for (let first = 6; first + BLOCK_VERTICES <= vertexCount; first += BLOCK_VERTICES) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, top = 0
    for (let v = first; v < first + BLOCK_VERTICES; v++) {
      const at = v * VERTEX_FLOATS
      minX = Math.min(minX, vertices[at]); maxX = Math.max(maxX, vertices[at])
      top = Math.max(top, vertices[at + 1])
      minZ = Math.min(minZ, vertices[at + 2]); maxZ = Math.max(maxZ, vertices[at + 2])
    }
    ctx.fillStyle = top < WALL ? '#3a3a3a' : '#7a7a7a'
    ctx.fillRect(minX, minZ, maxX - minX, maxZ - minZ)
  }
  return canvas
}

export function createMinimap(canvas, vertices, vertexCount) {
  const arena = drawArena(vertices, vertexCount)
  const ctx = canvas.getContext('2d')
  let size = 0

  // pickups may be missing, from a server without them.
  return function draw({ view, players, slot, match, targets, pickups = [], train }) {
    // Not clientWidth: the HUD can be scaled, which that leaves out.
    const wanted = Math.round(canvas.getBoundingClientRect().width * (devicePixelRatio || 1))
    if (wanted !== size) canvas.width = canvas.height = size = wanted
    if (!size) return
    const ratio = size / canvas.clientWidth
    const scale = size / (2 * REACH)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, size, size)
    ctx.save()
    ctx.translate(size / 2, size / 2)
    // Looking along -z at yaw 0, so turning the world by the yaw puts ahead at the top.
    ctx.rotate(view[3])
    ctx.scale(scale, scale)
    ctx.translate(-view[0], -view[2])
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(arena, -HALF, -HALF, 2 * HALF, 2 * HALF)
    const track = onTrack(train)
    const [rear, front] = [track.front - TRAIN_LENGTH, track.front].map((x) => Math.max(-HALF, Math.min(HALF, x)))
    if (front > rear) {
      ctx.fillStyle = '#fff'
      if (track.turned) ctx.fillRect(TRACK_X - 1.4, rear, 2.8, front - rear)
      else ctx.fillRect(rear, TRACK_Z - 1.4, front - rear, 2.8)
    }
    // Drops are not players: they can be shown.
    ctx.fillStyle = '#dc1f3a'
    for (let i = 0; i < TARGETS; i++) {
      const at = i * TARGET_FLOATS
      if (targets[at + 5] !== 1) continue
      ctx.beginPath()
      ctx.arc(targets[at], targets[at + 2], 3 / scale * ratio, 0, 2 * Math.PI)
      ctx.fill()
    }
    // Snipers are white diamonds, upright whichever way I look.
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1.5 / scale * ratio
    const side = 3.5 / scale * ratio
    for (let at = 0; at + 3 < pickups.length; at += 4) {
      if (pickups[at + 3] !== 1) continue
      ctx.save()
      ctx.translate(pickups[at], pickups[at + 2])
      ctx.rotate(-view[3])
      ctx.beginPath()
      ctx.moveTo(0, -side)
      ctx.lineTo(side, 0)
      ctx.lineTo(0, side)
      ctx.lineTo(-side, 0)
      ctx.closePath()
      ctx.stroke()
      ctx.restore()
    }
    const team = match?.teams[slot] ?? -1
    if (team >= 0) {
      ctx.fillStyle = TEAMS[team].color
      for (let i = 0; i < PLAYERS; i++) {
        const at = i * PLAYER_FLOATS
        if (i === slot || match.teams[i] !== team || players[at + 15] !== 1 || players[at + 10] <= 0) continue
        ctx.beginPath()
        ctx.arc(players[at], players[at + 2], 3.5 / scale * ratio, 0, 2 * Math.PI)
        ctx.fill()
      }
    }
    ctx.restore()
    // Me, in the middle, pointing ahead.
    const arrow = 6 * ratio
    ctx.translate(size / 2, size / 2)
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.moveTo(0, -arrow)
    ctx.lineTo(arrow * 0.7, arrow)
    ctx.lineTo(0, arrow * 0.5)
    ctx.lineTo(-arrow * 0.7, arrow)
    ctx.closePath()
    ctx.fill()
  }
}
