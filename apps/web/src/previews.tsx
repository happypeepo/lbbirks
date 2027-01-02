/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { Selection } from './pages/Selection'
import { InferencePlayground } from './preview/InferencePlayground'
import { ClassicMatchDev } from './preview/ClassicMatchDev'
import { sampleRoom, sampleOffers } from './networking/fixtures'
import type { Choice } from '../../../packages/shared/game.ts'

function Preview() {
  const [choice, select] = useState<Choice | null>(null)
  if (location.pathname === '/preview/board' || location.pathname === '/preview/inference') {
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

// Keep split/game styles in /preview/skribbl isolated from theme.css used by other previews.
if (location.pathname === '/preview/skribbl') {
  void import('./preview/SkribblPreview').then(({ SkribblPreview }) => {
    createRoot(document.getElementById('root')!).render(<SkribblPreview />)
  })
} else {
  void import('./components/theme.css').then(() => {
    createRoot(document.getElementById('root')!).render(<Preview />)
  })
}
