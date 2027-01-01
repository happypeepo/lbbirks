import { useEffect, useRef, useState } from 'react'
import { lookCounts as counts } from '../../../../packages/shared/avatar.ts'
import { Critter, Icon, type Look } from './Art'

let sound: AudioContext | undefined
export function clickSound() {
  try {
    sound ??= new AudioContext()
    const osc = sound.createOscillator(), volume = sound.createGain(), t = sound.currentTime
    osc.frequency.setValueAtTime(450,t)
    osc.frequency.exponentialRampToValueAtTime(840,t+.075)
    volume.gain.setValueAtTime(.038,t)
    volume.gain.exponentialRampToValueAtTime(.0001,t+.095)
    osc.connect(volume).connect(sound.destination)
    osc.start()
    osc.stop(t+.1)
  } catch { /* Audio output may be unavailable in embedded previews. */ }
}
export function Countdown({seconds, onEnd}:{seconds:number; onEnd:()=>void}) {
  const end = useRef(onEnd)
  end.current = onEnd
  const [remaining,set] = useState(seconds)
  useEffect(()=>{
    const deadline = Date.now()+seconds*1000
    const timer = setInterval(()=>{
      const left = Math.max(0,Math.ceil((deadline-Date.now())/1000))
      set(left)
      if(!left){ clearInterval(timer);end.current() }
    },150)
    return ()=>clearInterval(timer)
  },[seconds])
  return <span className="clock" role="timer">{remaining}s</span>
}
export function AvatarPicker({look, setLook}: {look: Look; setLook: (next: Look) => void}) {
  const arrows=(dir:number)=><div className="arrows">{['hat','face','color'].map((item,i)=>
    <button type="button" key={item} aria-label={(dir===1?'Next ':'Previous ')+item} onClick={()=>{
      const next:Look=[...look]
      next[i]=(next[i]+dir+counts[i])%counts[i]
      setLook(next)
    }}><Icon name={dir===1?'right':'left'}/></button>)}</div>
  return <div className="picker">
          {arrows(-1)}<Critter look={look}/>{arrows(1)}
          <button type="button" aria-label="Randomize avatar" className="dice" onClick={()=>setLook(look.map((v,i)=>(v+1+Math.floor(Math.random()*(counts[i]-1)))%counts[i]) as Look)}><Icon name="dice"/></button>
        </div>
}
