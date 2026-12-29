// The settings page of the menu: volume, mute, look sensitivity and graphics, kept in this browser.

const KEY = 'blood-fps-settings'
export const QUALITIES = ['low', 'medium', 'high']
const DEFAULTS = { volume: 100, muted: false, sensitivity: 1, quality: 'high' }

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
    quality: QUALITIES.includes(saved.quality) ? saved.quality : DEFAULTS.quality,
  }
}

// apply(settings) runs once now and again after every change.
export function createSettings(apply) {
  const settings = load()
  const volume = element('volume')
  const sensitivity = element('sensitivity')
  const buttons = [...element('quality').querySelectorAll('button')]

  // The track is drawn white up to the thumb.
  function setSlider(input, value, text) {
    input.value = value
    input.style.setProperty('--fill', `${(value - input.min) / (input.max - input.min) * 100}%`)
    input.nextElementSibling.textContent = text
  }

  function show() {
    setSlider(volume, settings.volume, settings.volume)
    setSlider(sensitivity, settings.sensitivity, `${settings.sensitivity.toFixed(2)}x`)
    for (const button of buttons) {
      const on = button.dataset.quality === settings.quality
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
  for (const button of buttons) button.addEventListener('click', () => change('quality', button.dataset.quality))
  const toggleMuted = () => change('muted', !settings.muted)
  element('mute').addEventListener('click', toggleMuted)

  show()
  apply(settings)
  return { settings, toggleMuted }
}
