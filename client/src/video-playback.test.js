import assert from 'node:assert/strict'
import { test } from 'node:test'
import { disableVideoTextTracks } from './video-playback.js'

test('disables every text track without modifying playback controls', () => {
  const tracks = [{ mode: 'showing' }, { mode: 'hidden' }]
  const video = { textTracks: tracks, controls: true }

  disableVideoTextTracks(video)

  assert.deepEqual(tracks.map((track) => track.mode), ['disabled', 'disabled'])
  assert.equal(video.controls, true)
})

test('ignores a video without text tracks', () => {
  assert.doesNotThrow(() => disableVideoTextTracks({}))
})
