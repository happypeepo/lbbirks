import { createRoot } from 'react-dom/client'
import { RoomProvider } from '../networking/index.ts'
import { Game } from './Game.tsx'
import '../split/style.css'
import './game.css'

createRoot(document.getElementById('root')!).render(<RoomProvider><Game /></RoomProvider>)
