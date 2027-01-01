import assert from 'node:assert/strict'
import test from 'node:test'
import { withoutInvite } from '../apps/web/src/play/analytics.ts'

test('a room code never reaches the visitor statistics', () => {
  for (const extra of ['', '?room=ABC234', '#room=ABC234', '?utm=x&room=ABC234#top']) {
    assert.deepEqual(withoutInvite({ type: 'pageview', url: `https://lbbirks.xyz/play/${extra}` }), {
      type: 'pageview',
      url: 'https://lbbirks.xyz/play/',
    })
  }
})
