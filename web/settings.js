// The settings page of the menu: volume, mute, look sensitivity, field of view, fisheye, HUD size and graphics, kept in this browser.

const KEY = 'blood-fps-settings'
const CHOICES = { fisheye: ['off', 'on'], quality: ['low', 'medium', 'high'] }
const DEFAULTS = { volume: 100, muted: false, sensitivity: 1, fov: 102, fisheye: 'off', hudSize: 100, quality: 'high' }

const element = (id) => document.getElementById(id)

// Anything stored may be old or edited by hand.
function load() {
  let saved = {}
  try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {} } catch {}
  const number = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
  return {
    volume: number(saved.volume, 0, 100, DEFAULTS.volume),
    muted: saved.muted === true,
    sensitivity: number(saved.sensitivity, 0.2, 3, DEFAULTS.sensitivity),
    fov: number(saved.fov, 80, 130, DEFAULTS.fov),
    hudSize: number(saved.hudSize, 80, 150, DEFAULTS.hudSize),
    ...Object.fromEntries(Object.entries(CHOICES).map(([name, values]) => [name, values.includes(saved[name]) ? saved[name] : DEFAULTS[name]])),
  }
}

// apply(settings) runs once now and again after every change.
export function createSettings(apply) {
  const settings = load()
  const volume = element('volume')
  const sensitivity = element('sensitivity')
  const fov = element('fov')
  const hudSize = element('hud-size')
  const buttons = Object.keys(CHOICES).flatMap((name) => [...element(name).querySelectorAll('button')].map((button) => ({ name, button })))

  // The track is drawn white up to the thumb.
  function setSlider(input, value, text) {
    input.value = value
    input.style.setProperty('--fill', `${(value - input.min) / (input.max - input.min) * 100}%`)
    input.nextElementSibling.textContent = text
  }

  function show() {
    setSlider(volume, settings.volume, settings.volume)
    setSlider(sensitivity, settings.sensitivity, `${settings.sensitivity.toFixed(2)}x`)
    setSlider(fov, settings.fov, `${settings.fov}\u00b0`)
    setSlider(hudSize, settings.hudSize, `${settings.hudSize}%`)
    for (const { name, button } of buttons) {
      const on = button.dataset.value === settings[name]
      button.classList.toggle('stamp', on)
      button.setAttribute('aria-pressed', on)
    }
  }

  function change(name, value) {
    settings[name] = value
    try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch {} // still applies, just not kept
    show()
    apply(settings)
  }

  volume.addEventListener('input', () => change('volume', Number(volume.value)))
  sensitivity.addEventListener('input', () => change('sensitivity', Number(sensitivity.value)))
  fov.addEventListener('input', () => change('fov', Number(fov.value)))
  hudSize.addEventListener('input', () => change('hudSize', Number(hudSize.value)))
  for (const { name, button } of buttons) button.addEventListener('click', () => change(name, button.dataset.value))
  const toggleMuted = () => change('muted', !settings.muted)
  element('mute').addEventListener('click', toggleMuted)

  show()
  apply(settings)
  return { settings, toggleMuted }
}
