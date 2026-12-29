/* eslint-env mocha */
import assert from 'node:assert/strict'
import { remainingObjectURLs } from './remainingObjectURLs.ts'

const attachment = (manifestCid) => ({ downloadData: { manifestCid } })
const [a, b, c] = ['a', 'b', 'c'].map(attachment)

describe('remainingObjectURLs', () => {
  it('keeps the URL of each remaining attachment', () => {
    assert.deepEqual(remainingObjectURLs([a, b, c], [a, c], ['urlA', 'urlB', 'urlC']), ['urlA', 'urlC'])
  })

  it('keeps an empty place for an attachment that is not loaded yet', () => {
    assert.deepEqual(remainingObjectURLs([a, b, c], [a, b], ['', 'urlB', '']), ['', 'urlB'])
  })
})
