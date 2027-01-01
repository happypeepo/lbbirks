import { createRoot } from 'react-dom/client'
import { RoomProvider } from '../networking/index.ts'
import { countVisits } from './analytics.ts'
import { Game } from './Game.tsx'
import '../split/style.css'
import './game.css'

createRoot(document.getElementById('root')!).render(<RoomProvider><Game /></RoomProvider>)

// Only Vercel serves the script, and only real visits should count.
if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') countVisits()
