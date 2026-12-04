'use strict'

// Code that scripts/update-dockerfile-version.js and scripts/publish-dockerimage.js share.

// Reads the `ARG NAME=value` lines of the Dockerfile, with the spaces and tabs that Docker allows
// around ARG. Group 1 is the text before the value, and group 2 is the value. Each line must be in
// the Dockerfile once. Else its layout changed, and the scripts that read it need an update.
function argLine (name, flags) {
  return new RegExp(`^([ \t]*ARG[ \t]+${name}=)(.*)$`, flags)
}

function readArg (dockerfile, name) {
  const lines = [...dockerfile.matchAll(argLine(name, 'gm'))]
  if (lines.length !== 1) throw new Error(`The Dockerfile has ${lines.length} "ARG ${name}=" lines, not 1.`)
  return lines[0][2]
}

function compareVersions (a, b) {
  const [x, y] = [a, b].map(version => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] - y[i]
  }
  return 0
}

module.exports = { argLine, compareVersions, readArg }
