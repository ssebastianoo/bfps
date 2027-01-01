// The menu's pages: home (join, or resume), private and match (filled by match.js), scores, settings and controls.
// Esc and back return home.

const menu = document.getElementById('menu')
const pages = [...menu.querySelectorAll('.page')]
let current = 'home'
let opener = null // the item that opened the page, to give focus back to

const visible = (element) => element.offsetParent !== null && !element.disabled

function show(name, focus = true) {
  current = name
  for (const page of pages) page.hidden = page.dataset.page !== name
  menu.scrollTop = 0
  if (!focus) return
  if (name !== 'home') menu.querySelector(`[data-page="${name}"] .return`).focus({ focusVisible: false })
  else opener?.focus()
}

for (const item of menu.querySelectorAll('[data-open]')) {
  item.addEventListener('click', () => {
    opener = item
    show(item.dataset.open)
  })
}
for (const back of menu.querySelectorAll('.return')) back.addEventListener('click', () => show('home'))

// Up and down go through the buttons of the page, like in any game menu. Sliders keep left and right.
// With a single button, as on scores and controls, the arrows scroll instead.
function step(event) {
  const page = pages.find(({ hidden }) => !hidden)
  const buttons = [...page.querySelectorAll('button, input')].filter(visible)
  if (buttons.length < 2) return false
  const at = buttons.indexOf(document.activeElement)
  const next = event.key === 'ArrowDown' ? at + 1 : at - 1
  buttons[(next + buttons.length) % buttons.length].focus()
  return true
}

/** Handles a key while the menu is open; true if it took it. */
export function menuKey(event) {
  if (menu.hidden) return false
  if (event.key === 'Escape' && current !== 'home') {
    show('home')
    return true
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') return step(event)
  return false
}

/** Back to the first page, as it is each time the menu opens. */
export function resetMenu() {
  opener = null
  show('home', false)
}

export const menuPage = () => current
