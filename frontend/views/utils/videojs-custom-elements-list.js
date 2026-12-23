'use strict'

// List of custom elements (Reference: https://developer.mozilla.org/en-US/docs/Web/API/Web_components) brought in by Video.js
// that are used in our app. The build tells Vue's compiler not to treat them as Vue components.
// Loaded by Gruntfile.js, which runs directly in Node.js. So it uses `module.exports`, and can't import from aliases like '@common'.
module.exports = [
  'video-player',
  'audio-player',
  'media-container',
  'media-controls',
  'media-controls-content',
  'media-gesture',
  'media-hotkey',
  'media-play-button',
  'media-time-slider',
  'media-slider-track',
  'media-slider-buffer',
  'media-slider-fill',
  'media-slider-thumb',
  'media-slider-value',
  'media-time',
  'media-mute-button',
  'media-volume-slider',
  'media-playback-rate-button',
  'media-menu',
  'media-menu-content',
  'media-menu-radio-item',
  'media-playback-rate-radio-group',
  'media-fullscreen-button'
]
