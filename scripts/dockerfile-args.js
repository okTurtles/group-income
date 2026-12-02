'use strict'

// Reads the `ARG NAME=value` lines of the Dockerfile for scripts/update-dockerfile-version.js and
// scripts/publish-dockerimage.js. Each line must be in the Dockerfile once. Else its layout
// changed, and the scripts that read it need an update.

function argLine (name, flags) {
  return new RegExp(`^ARG ${name}=(.*)$`, flags)
}

function readArg (dockerfile, name) {
  const lines = [...dockerfile.matchAll(argLine(name, 'gm'))]
  if (lines.length !== 1) throw new Error(`The Dockerfile has ${lines.length} "ARG ${name}=" lines, not 1.`)
  return lines[0][1]
}

module.exports = { argLine, readArg }
