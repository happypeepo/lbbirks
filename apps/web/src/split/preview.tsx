import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Critter, Icon, Logo, palette, type Look } from './Art'
import { Surface } from '../canvas/Surface'
import { categories, type Drawing } from '../../../../packages/shared/game.ts'
import './style.css'

type Screen = 'home' | 'join' | 'room' | 'choose' | 'draw' | 'result'
let sound: AudioContext | undefined
function clickSound() {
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
function Countdown({seconds, onEnd}:{seconds:number; onEnd:()=>void}) {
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
function App() {
  const [name,setName]=useState('')
  const player=name.trim() || 'Doodlebug'
  const [screen,go]=useState<Screen>('home')
  const [look,setLook]=useState<Look>([0,0,0])
  const [code,setCode]=useState('')
  const [error,setError]=useState(false)
  const [audio,setAudio]=useState(true)
  const [words,setWords]=useState<string[]>([])
  const [word,setWord]=useState('')
  const [image,setImage]=useState('')
  const [expanded,expand]=useState(false)
  const pen=useRef<Drawing>(null)
  const help=useRef<HTMLDialogElement>(null)
  const counts=[4,3,palette.length]
  const arrows=(dir:number)=><div className="arrows">{['hat','face','color'].map((item,i)=>
    <button key={item} aria-label={(dir===1?'Next ':'Previous ')+item} onClick={()=>{
      const next:Look=[...look]
      next[i]=(next[i]+dir+counts[i])%counts[i]
      setLook(next)
    }}><Icon name={dir===1?'right':'left'}/></button>)}</div>
  function choose(){
    const pool=new Set<string>()
    while(pool.size<3)pool.add(categories[Math.floor(Math.random()*categories.length)])
    setWords([...pool])
    go('choose')
  }
  function start(label:string){setWord(label);go('draw')}
  function finish(){
    const bitmap=pen.current?.snapshot()
    if(!bitmap)return
    const canvas=document.createElement('canvas')
    canvas.width=bitmap.width
    canvas.height=bitmap.height
    const ctx=canvas.getContext('2d')!
    ctx.putImageData(bitmap,0,0)
    ctx.globalCompositeOperation='destination-over'
    ctx.fillStyle='white'
    ctx.fillRect(0,0,bitmap.width,bitmap.height)
    setImage(canvas.toDataURL())
    go('result')
  }
  function home(){setError(false);go('home')}
  const drawing=screen==='draw'
  return <div className={'game '+screen+(expanded?' focus-mode':'')} onClick={e=>{
    if(audio && (e.target as Element).closest('button')) clickSound()
  }}>
    <div className="sky" aria-hidden="true"/>
    <nav>
      <button className="round info" aria-label="How to play" onClick={()=>help.current?.showModal()}><Icon name="help"/></button>
      <button className="round" aria-label={audio?'Mute sounds':'Enable sounds'} aria-pressed={audio} onClick={()=>setAudio(!audio)}><Icon name={audio?'speaker':'mute'}/></button>
      <button className="round" aria-label={expanded?'Exit focus mode':'Focus mode'} aria-pressed={expanded} onClick={()=>expand(!expanded)}><Icon name={expanded?'close':'expand'}/></button>
    </nav>
    <main>
      {!drawing && <Logo/>}
      {screen==='home' && <section className="panel setup" aria-label="Customize your player">
        <label className="field"><Icon name="pencil"/><input aria-label="Player name" maxLength={22} placeholder="Enter your name" value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')choose()}}/></label>
        <div className="picker">
          {arrows(-1)}<Critter look={look}/>{arrows(1)}
          <button aria-label="Randomize avatar" className="dice" onClick={()=>setLook(look.map((v,i)=>(v+1+Math.floor(Math.random()*(counts[i]-1)))%counts[i]) as Look)}><Icon name="dice"/></button>
        </div>
        <button className="key green play" onClick={choose}><Icon name="play"/>Play!</button>
        <div className="row">
          <button className="key blue" onClick={()=>{setCode(Math.random().toString(36).slice(2,6).toUpperCase());go('room')}}><Icon name="people"/>Create room</button>
          <button className="key gold" onClick={()=>{setCode('');go('join')}}><Icon name="join"/>Join room</button>
        </div>
      </section>}
      {screen==='join'&& <form className="panel" onSubmit={e=>{e.preventDefault();if(code==='INK4') go('room');else setError(true)}}>
        <h1>Join a room</h1><p>Try the demo room <strong>INK4</strong></p>
        <input className="field" aria-label="Room code" autoFocus placeholder="Room code" value={code} maxLength={4} onChange={e=>{setCode(e.target.value.trim().toUpperCase());setError(false)}}/>
        {error&&<p role="alert">No such room. Try INK4.</p>}
        <div className="row"><button type="button" className="key" onClick={home}>Back</button><button className="key green">Join</button></div>
      </form>}
      {screen==='room'&& <section className="panel">
        <p>Room preview</p><h1>{code}</h1>
        <div className="person"><Critter look={look}/>{player} (you)</div>
        {code==='INK4'&&<div className="person"><Critter look={[2,1,2]}/>Ari · demo player</div>}
        <p>Practice locally while multiplayer is in development.</p>
        <button className="key green" onClick={choose}>Start practice</button><button className="link" onClick={home}>Leave</button>
      </section>}
      {screen==='choose'&& <section className="panel" data-testid="prompts">
        <div className="row"><h1>Pick a word</h1><Countdown seconds={10} onEnd={()=>start(words[Math.floor(Math.random()*3)])}/></div>
        {words.map((label,i)=><button className={'key '+['gold','blue','green'][i]} key={label} onClick={()=>start(label)}>{label}</button>)}
        <button className="link" onClick={home}>Back</button>
      </section>}
      {drawing&& <section className="panel sketch">
        <div className="row"><h1>Draw {word}</h1><Countdown seconds={60} onEnd={finish}/></div>
        <Surface ref={pen}/>
        <div className="row"><button className="key" onClick={()=>pen.current?.clear()}>Clear</button>
        <button className="key green" onClick={finish}>Finish sketch</button></div>
        <button className="link" onClick={home}>Exit practice</button>
      </section>}
      {screen==='result'&&<section className="panel">
        <h1>{player} drew {word}!</h1>
        <img className="resultArt" src={image} alt="Your sketch"/>
        <a download={'lbbirks-'+word+'.png'} href={image}>Save drawing</a>
        <div className="row"><button className="key" onClick={home}>Home</button><button className="key green" onClick={choose}>Play again</button></div>
      </section>}
    </main>
    <dialog ref={help} className="panel">
      <h1>How to play</h1>
      <p>Choose a look and hit Play! Pick one of three words before the ten-second timer runs out.</p>
      <p>Draw with a finger or mouse for up to a minute. Save your masterpiece or try another word.</p>
      <p>This is a design preview. AI guesses and online rooms are coming later.</p>
      <button className="key green" onClick={()=>help.current?.close()}>Got it!</button>
    </dialog>
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
