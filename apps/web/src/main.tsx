import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { Selection } from './pages/Selection'
import { InferencePlayground } from './preview/InferencePlayground'
import { ClassicMatchDev } from './preview/ClassicMatchDev'
import { sampleRoom, sampleOffers } from './networking/fixtures'
import type { Choice } from '../../../packages/shared/game.ts'
import './components/theme.css'

function Preview() {
  const [choice, select] = useState<Choice | null>(() =>
    location.pathname === '/preview/board' ? sampleOffers[0] : null)
  if (location.pathname === '/preview/inference') {
    return <InferencePlayground />
  }
  if (location.pathname === '/preview/play') {
    return <ClassicMatchDev />
  }
  if (choice) {
    return <InferencePlayground choice={choice} onExit={() => select(null)} />
  }
  return <main>
    <header><b>Lbbirks.io</b><small>Offline preview</small></header>
    <Selection room={sampleRoom} choices={sampleOffers} onSelect={select} />
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
