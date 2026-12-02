'use strict'

// Sets the pinned Group Income and chel versions in the Dockerfile, with the SHA-256 of each
// release file that the Docker build downloads. The script downloads those files (about 90 MB)
// from the same URLs as the Dockerfile and hashes them, so it also proves that the URLs work.
// It uses only Node built-ins and no shell, so it works the same on macOS and Linux.

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')

const USAGE = `Usage: node scripts/update-dockerfile-version.js [options]

Sets the Group Income and chel versions in the Dockerfile, and the SHA-256 of each
file that the Docker build downloads.

Options:
  --gi <version>    Group Income version (default: the latest release on GitHub)
  --chel <version>  chel version (default: @chelonia/cli in the package.json of
                    that Group Income release)
  --dry-run         Show the changes, but do not write the Dockerfile
  -h, --help        Show this help

Set GITHUB_TOKEN to raise the GitHub API rate limit (60 requests per hour).`

const DOCKERFILE = path.resolve(__dirname, '..', 'Dockerfile')
const PACKAGE_JSON = path.resolve(__dirname, '..', 'package.json')
const GI_RAW = 'https://raw.githubusercontent.com/okTurtles/group-income'
// CMD in the Dockerfile uses `chel serve --config`, which needs chel 3.5.0 or newer.
const MIN_CHEL_VERSION = '3.5.0'
// The Dockerfile ARG lines that this script sets, in Dockerfile order.
const ARG_NAMES = ['CHEL_VERSION', 'CHEL_SHA256_AARCH64', 'CHEL_SHA256_X86_64', 'GI_VERSION', 'GI_SHA256', 'GI_DEBUG_SHA256']

// Returns the version without a leading "v". Throws if it is not an exact X.Y.Z version.
function exactVersion (version, source) {
  const match = /^v?(\d+\.\d+\.\d+)$/.exec(version)
  if (!match) throw new Error(`${source} is "${version}", which is not an exact version (X.Y.Z).`)
  return match[1]
}

function compareVersions (a, b) {
  const [x, y] = [a, b].map(version => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] - y[i]
  }
  return 0
}

function argLine (name, flags) {
  return new RegExp(`^ARG ${name}=(.*)$`, flags)
}

// Each ARG line must be in the Dockerfile once. Else its layout changed, and this script
// needs an update.
function readArgs (dockerfile) {
  const values = {}
  for (const name of ARG_NAMES) {
    const lines = [...dockerfile.matchAll(argLine(name, 'gm'))]
    if (lines.length !== 1) throw new Error(`The Dockerfile has ${lines.length} "ARG ${name}=" lines, not 1.`)
    values[name] = lines[0][1]
  }
  return values
}

async function get (url, method = 'GET') {
  const headers = { 'User-Agent': 'group-income/update-dockerfile-version' }
  if (new URL(url).host === 'api.github.com') {
    headers.Accept = 'application/vnd.github+json'
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  let res
  try {
    res = await fetch(url, { method, headers })
  } catch (err) {
    throw new Error(`${method} ${url}: ${err.cause?.message ?? err.message}`)
  }
  if (!res.ok) {
    const hint = res.headers.get('x-ratelimit-remaining') === '0' ? ' (GitHub API rate limit: set GITHUB_TOKEN)' : ''
    throw new Error(`${method} ${url}: ${res.status} ${res.statusText}${hint}`)
  }
  return res
}

// With no version, gets the latest release.
async function getRelease (repo, version) {
  const which = version ? `tags/v${version}` : 'latest'
  return (await get(`https://api.github.com/repos/okTurtles/${repo}/releases/${which}`)).json()
}

async function sha256 (url) {
  const res = await get(url)
  const hash = crypto.createHash('sha256')
  try {
    for await (const chunk of res.body) hash.update(chunk)
  } catch (err) {
    throw new Error(`GET ${url}: ${err.cause?.message ?? err.message}`)
  }
  return hash.digest('hex')
}

async function main () {
  const { values: opts } = parseArgs({
    options: {
      gi: { type: 'string' },
      chel: { type: 'string' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (opts.help) {
    console.log(USAGE)
    return
  }

  const dockerfile = fs.readFileSync(DOCKERFILE, 'utf8')
  const oldValues = readArgs(dockerfile)

  const giRelease = await getRelease('group-income', opts.gi && exactVersion(opts.gi, '--gi'))
  const gi = exactVersion(giRelease.tag_name, 'The tag of the Group Income release')
  const localVersion = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')).version
  if (gi !== localVersion) {
    console.log(`Note: using Group Income ${gi}, but the package.json here has version ${localVersion}.`)
  }

  let chel
  if (opts.chel) {
    chel = exactVersion(opts.chel, '--chel')
  } else {
    const pkg = await (await get(`${GI_RAW}/v${gi}/package.json`)).json()
    chel = exactVersion(pkg.dependencies['@chelonia/cli'], `@chelonia/cli in the package.json of v${gi}`)
  }
  if (compareVersions(chel, MIN_CHEL_VERSION) < 0) {
    throw new Error(`chel ${chel} is too old: the Dockerfile's CMD needs chel ${MIN_CHEL_VERSION} or newer.`)
  }
  console.log(`Group Income ${gi}, chel ${chel}`)

  const chelLatest = await getRelease('chel')
  const chelLatestVersion = exactVersion(chelLatest.tag_name, 'The tag of the latest chel release')
  if (compareVersions(chelLatestVersion, chel) > 0) {
    console.log(`Note: chel ${chelLatestVersion} is out. Use it (--chel ${chelLatestVersion}) only if Group Income ${gi} works with it.`)
  }
  const chelRelease = chelLatestVersion === chel ? chelLatest : await getRelease('chel', chel)

  // The Docker build downloads chelonia.json from the git tag, with no hash to check.
  await get(`${GI_RAW}/v${gi}/chelonia.json`, 'HEAD')

  const giDownloads = `https://github.com/okTurtles/group-income/releases/download/v${gi}`
  const chelDownloads = `https://github.com/okTurtles/chel/releases/download/v${chel}`
  const files = [
    ['GI_SHA256', giRelease, giDownloads, `gi-v${gi}.tgz`],
    ['GI_DEBUG_SHA256', giRelease, giDownloads, `gi-v${gi}.debug.tgz`],
    ['CHEL_SHA256_X86_64', chelRelease, chelDownloads, `chel-v${chel}-x86_64-unknown-linux-gnu.tar.gz`],
    ['CHEL_SHA256_AARCH64', chelRelease, chelDownloads, `chel-v${chel}-aarch64-unknown-linux-gnu.tar.gz`]
  ].map(([arg, release, downloads, name]) => ({
    arg,
    name,
    release,
    url: `${downloads}/${name}`,
    asset: release.assets.find(asset => asset.name === name)
  }))
  const missing = files.filter(file => !file.asset)
  if (missing.length) {
    throw new Error(`These release files are missing:\n${missing.map(file => `  ${file.name} (${file.release.html_url})`).join('\n')}`)
  }

  const megabytes = Math.round(files.reduce((sum, file) => sum + file.asset.size, 0) / 1e6)
  console.log(`Downloading and hashing ${files.length} files (${megabytes} MB)...`)
  const newValues = { CHEL_VERSION: chel, GI_VERSION: gi }
  await Promise.all(files.map(async (file) => {
    const hex = await sha256(file.url)
    if (file.asset.digest && file.asset.digest !== `sha256:${hex}`) {
      throw new Error(`${file.name}: the download has sha256:${hex}, but GitHub lists ${file.asset.digest}.`)
    }
    newValues[file.arg] = hex
  }))

  let newDockerfile = dockerfile
  const changes = []
  for (const name of ARG_NAMES) {
    if (newValues[name] === oldValues[name]) continue
    changes.push(`  ${name}: ${oldValues[name]} → ${newValues[name]}`)
    newDockerfile = newDockerfile.replace(argLine(name, 'm'), `ARG ${name}=${newValues[name]}`)
  }
  if (!changes.length) {
    console.log('The Dockerfile is already up to date.')
    return
  }
  console.log(`Changes to the Dockerfile:\n${changes.join('\n')}`)
  if (opts['dry-run']) {
    console.log('Dry run: the Dockerfile was not written.')
    return
  }
  fs.writeFileSync(DOCKERFILE, newDockerfile)
  console.log('Wrote the Dockerfile. Review it with `git diff Dockerfile`, then commit it.')
}

main().catch(err => {
  console.error(err.message)
  process.exit(1)
})
