import { offers, type Room } from '../../../../packages/shared/game.ts'
export const sampleRoom: Room = {
  code: 'INK4',
  players: ['Ari', 'Sam'].map((name, i) => ({ id: String(i), name, score: 0 }))
}
export const sampleOffers = offers([0, 1, 2])
