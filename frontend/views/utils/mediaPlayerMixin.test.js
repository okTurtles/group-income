/* eslint-env mocha */
import assert from 'node:assert/strict'
import mediaPlayerMixin from './mediaPlayerMixin.ts'

// Runs mounted() on a fake player and returns every restoreSettings() call it made.
const mountPlayer = (isMinimalMode) => {
  const calls = []
  const fakePlayer = {
    isMinimalMode,
    restoreSettings: (keys) => { calls.push(keys) }
  }
  mediaPlayerMixin.mounted.call(fakePlayer)
  return calls
}

describe('mediaPlayerMixin', () => {
  it('restores the saved volume and mute on a normal player', () => {
    assert.deepEqual(mountPlayer(false), [['volume', 'muted']])
  })

  it('does not restore them on a minimal player, which has no controls to undo them', () => {
    assert.deepEqual(mountPlayer(true), [])
  })
})
