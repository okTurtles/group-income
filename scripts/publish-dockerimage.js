'use strict'

// Builds the Docker image for linux/amd64 and linux/arm64 and pushes it, tagged with the
// GI_VERSION of the Dockerfile and "latest". Run scripts/update-dockerfile-version.js and commit
// the Dockerfile first. It uses only Node built-ins and runs commands without a shell, so it works
// the same on macOS and Linux.

const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')
const { compareVersions, readArg } = require('./dockerfile-args.js')

const USAGE = `Usage: node scripts/publish-dockerimage.js [options]

Builds the Docker image for linux/amd64 and linux/arm64, and pushes it as
<image>:<GI_VERSION in the Dockerfile> and <image>:latest. Without --no-latest,
GI_VERSION must be the version in package.json, and must not be older than the
Group Income version of <image>:latest.

It stops if <image>:<GI_VERSION> exists, unless --force. This check comes
before the build, so two publishers of the same version at the same time can
both pass it, and the second push replaces the first image. To stop this, on
Docker Hub go to Settings > General > Tag mutability settings, and select
"Specific tags are immutable" with the rule ^[0-9]+\\.[0-9]+\\.[0-9]+$ ("latest"
must stay mutable). Then --force works only when this setting is off.

Options:
  --image <name>    Image name (default: okturtles/groupincome)
  --builder <name>  buildx builder to use; made if it does not exist (default: gi)
  --no-latest       Do not tag the image as latest (for a fix to an older release)
  --force           Push even if the version tag exists, which replaces its image
  --dry-run         Do the checks, and show the commands that would change something
  -h, --help        Show this help`

const ROOT = path.resolve(__dirname, '..')
const PLATFORMS = ['linux/amd64', 'linux/arm64']
// The build sets this label to GI_VERSION. The publish of the next release reads it from "latest".
const VERSION_LABEL = 'org.opencontainers.image.version'
const DOCKER_HUB = 'docker.io'

// Shows the command as you would type it in a shell.
function show (args) {
  return args.map(arg => /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`).join(' ')
}

// A quiet command returns its output; the others use the terminal.
function exec (args, quiet) {
  return spawnSync(args[0], args.slice(1), { cwd: ROOT, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' })
}

// If the command fails, the script stops with the exit code of the command.
function mustExec (args, quiet) {
  if (!quiet) console.log(`$ ${show(args)}`)
  const result = exec(args, quiet)
  if (result.status !== 0) {
    const output = result.error?.message ?? result.stderr?.trim()
    const err = new Error(`Failed: ${show(args)}${output ? `\n${output}` : ''}`)
    err.exitCode = result.status || 1
    throw err
  }
  return result.stdout
}

// The registry host and the repository of the image. Like Docker, the first part of the name is a
// registry host only if it has "." or ":", or is "localhost". Else the image is on Docker Hub.
function splitImage (image) {
  const [first, ...rest] = image.split('/')
  const hasHost = rest.length > 0 && (/[.:]/.test(first) || first === 'localhost')
  return hasHost ? { registry: first, repo: rest.join('/') } : { registry: DOCKER_HUB, repo: image }
}

function imageExists (ref) {
  const result = exec(['docker', 'buildx', 'imagetools', 'inspect', ref], true)
  if (result.status === 0) return true
  // A missing tag gives "<ref>: not found". Docker Hub gives "repository does not exist or may
  // require authorization" both for a missing repository and for one that this login cannot read,
  // where the tag can exist. So only "not found" proves that the tag is missing.
  if (/: not found$/m.test(result.stderr)) return false
  if (/repository does not exist/.test(result.stderr)) {
    throw new Error(`Cannot read ${ref}: its repository does not exist, or this login cannot read it. Make the repository, or log in as a user that can read it, then try again.`)
  }
  throw new Error(`Cannot check if ${ref} exists:\n${result.error?.message ?? result.stderr.trim()}`)
}

// The platforms on the "Platforms:" line of each node of the builder. Without QEMU emulation, a
// Linux builder lists only the platforms of its CPU.
function builderPlatforms (builder) {
  const info = mustExec(['docker', 'buildx', 'inspect', '--bootstrap', builder], true)
  return [...info.matchAll(/^Platforms:(.*)$/gm)]
    .flatMap(([, list]) => list.split(','))
    // buildx marks the platforms given to `docker buildx create --platform` with "*".
    .map(platform => platform.trim().replace(/\*$/, ''))
    .filter(Boolean)
}

function main () {
  const { values: opts } = parseArgs({
    options: {
      image: { type: 'string', default: 'okturtles/groupincome' },
      builder: { type: 'string', default: 'gi' },
      'no-latest': { type: 'boolean' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (opts.help) {
    console.log(USAGE)
    return
  }
  const dryRun = opts['dry-run']
  // In a dry run, shows the command instead of running it.
  const run = args => dryRun ? console.log(`Dry run, would run: ${show(args)}`) : mustExec(args)

  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8')
  const giVersion = readArg(dockerfile, 'GI_VERSION')
  const chelVersion = readArg(dockerfile, 'CHEL_VERSION')
  // "latest" must not move back to an older release. On master, package.json has the newest
  // release, also when the Dockerfile is set to an older release for a fix. An older checkout has
  // an older package.json too: the VERSION_LABEL check of "latest" below stops that case.
  const localVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  if (!opts['no-latest'] && giVersion !== localVersion) {
    throw new Error(`The Dockerfile has Group Income ${giVersion}, but package.json has ${localVersion}. Use --no-latest to publish an older release, or update the Dockerfile.`)
  }
  const tags = [giVersion, ...(opts['no-latest'] ? [] : ['latest'])].map(tag => `${opts.image}:${tag}`)
  const [versionTag, latestTag] = tags
  console.log(`Image: ${tags.join(', ')} (Group Income ${giVersion}, chel ${chelVersion})`)

  // The build uses the files on disk. They must be the committed ones, so that the image
  // matches the repo.
  const changes = mustExec(['git', 'status', '--porcelain', '--', 'Dockerfile', '.dockerignore'], true)
  if (changes) throw new Error(`Commit these files first, so that the image matches the repo:\n${changes.trimEnd()}`)

  if (exec(['docker', 'buildx', 'version'], true).status !== 0) {
    throw new Error('This needs docker buildx: install OrbStack or Docker Desktop (macOS), or Docker Engine with the buildx plugin (Linux).')
  }

  const { registry, repo } = splitImage(opts.image)
  // Logs in before the build, so that a missing login stops the script now and not at the push,
  // minutes later. Uses the saved credentials, or asks for them.
  run(['docker', 'login', registry])

  // Docker Hub lets a push replace a tag, but a published version must not change without a reason.
  // The push comes minutes after this check, so it cannot stop two publishers of the same version
  // at the same time. Immutable tags on Docker Hub can (see USAGE).
  if (imageExists(versionTag)) {
    if (!opts.force) throw new Error(`${versionTag} exists already. To replace it, use --force.`)
    console.log(`Note: ${versionTag} exists already. --force replaces it. If the tag is immutable on Docker Hub, turn that setting off first, or the push fails after the build.`)
  }

  if (latestTag && imageExists(latestTag)) {
    const image = JSON.parse(mustExec(['docker', 'buildx', 'imagetools', 'inspect', latestTag, '--format', '{{json .Image}}'], true))
    // A multi-platform image gives one config for each platform.
    const latestVersion = (image.config ?? Object.values(image)[0].config).Labels?.[VERSION_LABEL]
    // Images published before VERSION_LABEL have no label. Only the package.json check covers them.
    if (latestVersion && compareVersions(giVersion, latestVersion) < 0) {
      throw new Error(`${latestTag} has Group Income ${latestVersion}, which is newer than ${giVersion}. Use --no-latest to publish an older release.`)
    }
  }

  if (exec(['docker', 'buildx', 'inspect', opts.builder], true).status !== 0) {
    // No --use: every command gives --builder, so the default builder of the user stays the same.
    run(['docker', 'buildx', 'create', '--name', opts.builder, '--driver', 'docker-container'])
  }
  if (!dryRun) {
    console.log(`Starting the builder ${opts.builder}...`)
    const platforms = builderPlatforms(opts.builder)
    const missing = PLATFORMS.filter(platform => !platforms.includes(platform))
    if (missing.length) {
      throw new Error(`The builder ${opts.builder} cannot build ${missing.join(' and ')}. It lists: ${platforms.join(', ') || 'no platforms'}.\nOn Linux, install the QEMU emulators: docker run --privileged --rm tonistiigi/binfmt --install all\nThen remove the builder (docker buildx rm ${opts.builder}), so that this script makes it again.`)
    }
  }

  // The builder keeps its cache between releases. With the cache, the base stage's `apt-get -y
  // upgrade` layer is never built again (the base image is pinned), so the image misses Debian
  // security updates.
  // Only the version tag is built and pushed. "latest" moves to it after the checks, so a bad
  // image never becomes "latest".
  run(['docker', 'buildx', 'build', '--builder', opts.builder, '--no-cache', '--platform', PLATFORMS.join(','), '--label', `${VERSION_LABEL}=${giVersion}`, '-t', versionTag, '--push', '.'])

  const inspectArgs = ref => ['docker', 'buildx', 'imagetools', 'inspect', ref, '--format', '{{json .Manifest}}']
  const tagLatestArgs = digest => ['docker', 'buildx', 'imagetools', 'create', '--tag', latestTag, `${opts.image}@${digest}`]
  if (dryRun) {
    console.log(`Dry run, would check: ${show(inspectArgs(versionTag))}`)
    if (latestTag) run(tagLatestArgs('<digest>'))
    return
  }
  const manifest = JSON.parse(mustExec(inspectArgs(versionTag), true))
  // The "unknown/unknown" entries are the build attestations.
  const pushed = manifest.manifests.map(({ platform }) => `${platform.os}/${platform.architecture}`)
  const missing = PLATFORMS.filter(platform => !pushed.includes(platform))
  if (missing.length) throw new Error(`${versionTag} has no ${missing.join(' or ')} image. It has: ${pushed.join(', ')}.`)

  // Points "latest" at the checked image without a new build. If this fails, run the command in
  // the error again: a new run of this script would need --force and would make a new image.
  if (latestTag) {
    mustExec(tagLatestArgs(manifest.digest))
    const latest = JSON.parse(mustExec(inspectArgs(latestTag), true))
    if (latest.digest !== manifest.digest) throw new Error(`${latestTag} is not the same image as ${versionTag}.`)
  }
  console.log(`Published ${tags.join(' and ')}, digest ${manifest.digest}`)
  if (registry === DOCKER_HUB) console.log(`https://hub.docker.com/r/${repo}/tags`)
}

try {
  main()
} catch (err) {
  console.error(err.message)
  process.exit(err.exitCode ?? 1)
}
