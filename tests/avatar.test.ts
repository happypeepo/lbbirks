import test from 'node:test'
import assert from 'node:assert/strict'
import { validateRoomCreate, validateRoomJoin } from '../packages/shared/protocol.ts'

test('only accept valid hat, face and palette indexes, including on invites', () => {
  for (const parse of [validateRoomCreate, (payload: object) => validateRoomJoin({code: 'ABCDEF', ...payload})]) {
    for (const look of [[0,0,0], [3,2,5]]) {
      const result = parse({ name: 'Duck', look })
      assert.ok(result.ok)
      assert.deepEqual(result.value.look, look)
    }
    for (const look of [null, {}, '123', [0,0], [0,0,0,0], [-1,0,0], [4,0,0], [1,3,0], [1,1,6], [1,0.2,2]]) {
      assert.equal(parse({ name: 'Duck', look }).ok, false)
    }
    assert.ok(parse({ name: 'Duck' }).ok)
  }
})
