const RATE = 22_050
const BEAT = 0.6
const CHORD = 8 * BEAT
// Cmaj7, Am7, Fmaj7 and G, as MIDI notes.
const chords = [[48, 55, 64, 71], [45, 52, 60, 67], [41, 48, 57, 64], [43, 50, 59, 62]]
// One row per chord, half a beat per step. C major pentatonic, so nothing ever clashes.
const melody = [
  [76, 0, 0, 79, 0, 0, 84, 0, 0, 0, 81, 0, 79, 0, 0, 0],
  [72, 0, 0, 76, 0, 0, 81, 0, 0, 0, 79, 0, 0, 0, 76, 0],
  [69, 0, 0, 72, 0, 0, 76, 0, 0, 0, 74, 0, 72, 0, 0, 0],
  [74, 0, 0, 79, 0, 0, 0, 0, 76, 0, 74, 0, 0, 0, 0, 0],
  [79, 0, 76, 0, 0, 0, 72, 0, 0, 0, 74, 0, 76, 0, 0, 0],
  [81, 0, 0, 79, 0, 0, 76, 0, 0, 0, 0, 0, 72, 0, 74, 0],
  [76, 0, 72, 0, 0, 0, 69, 0, 0, 0, 72, 0, 0, 0, 74, 0],
  [79, 0, 0, 0, 74, 0, 0, 0, 71, 0, 0, 0, 0, 0, 0, 0],
]

/** Plays the tune into memory once, so looping it costs the phone nothing while the AI is working. */
async function renderLoop(): Promise<AudioBuffer> {
  const length = melody.length * CHORD
  const offline = new OfflineAudioContext(1, 2 * length * RATE, RATE)
  const warm = offline.createBiquadFilter()
  warm.frequency.value = 900
  warm.connect(offline.destination)

  function note(midi: number, start: number, type: OscillatorType, volume: number, attack: number, end: number) {
    const osc = offline.createOscillator()
    const gain = offline.createGain()
    osc.type = type
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12)
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(volume, start + attack)
    gain.gain.setTargetAtTime(0, start + end, type === 'sine' ? 0.35 : 0.8)
    osc.connect(gain).connect(type === 'sine' ? offline.destination : warm)
    osc.start(start)
    osc.stop(start + end + 4)
  }
  // Twice, keeping the second time: its start already carries the last notes fading out, so the loop has no seam.
  for (const pass of [0, length]) {
    melody.forEach((row, i) => {
      for (const midi of chords[i % chords.length]) note(midi, pass + i * CHORD, 'triangle', 0.012, 1.5, CHORD - 0.6)
      row.forEach((midi, step) => {
        if (midi) note(midi, pass + i * CHORD + (step * BEAT) / 2, 'sine', 0.022, 0.012, 0.03)
      })
    })
  }
  const played = await offline.startRendering()
  const loop = new AudioBuffer({ length: length * RATE, sampleRate: RATE })
  loop.copyToChannel(played.getChannelData(0).subarray(length * RATE), 0)
  return loop
}

let tune: Promise<AudioBuffer> | undefined

/** Loops quiet music until the returned function is called. It pauses while the page is hidden. */
export function playMusic(): () => void {
  let context: AudioContext | undefined
  let stopped = false

  async function wake() {
    if (document.hidden) return
    try {
      if (context) return await context.resume()
      context = new AudioContext()
      const { destination } = context
      const source = context.createBufferSource()
      source.loop = true
      source.connect(destination)
      source.buffer = await (tune ??= renderLoop())
      if (!stopped) source.start()
    } catch { /* No audio output: the game works without music. */ }
  }
  const pauseWhenHidden = () => void (document.hidden ? context?.suspend() : context && wake())

  // Browsers allow sound only after the player has pressed something.
  if (navigator.userActivation?.hasBeenActive) void wake()
  for (const type of ['click', 'keydown']) window.addEventListener(type, wake)
  document.addEventListener('visibilitychange', pauseWhenHidden)
  return () => {
    stopped = true
    for (const type of ['click', 'keydown']) window.removeEventListener(type, wake)
    document.removeEventListener('visibilitychange', pauseWhenHidden)
    void context?.close()
  }
}
