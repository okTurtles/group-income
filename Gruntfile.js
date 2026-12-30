'use strict'

// TODO: REMOVEME. This prevents tests from running
// if (process.env['CI']) process.exit(1)

// =======================
// Entry point.
//
// Ensures:
//
// - Babel support is available on the backend, in Mocha tests, etc.
// - Environment variables are set to different values depending
//   on whether we're in a production environment or otherwise.
//
// =======================

const util = require('util')
const chalk = require('chalk')
const crypto = require('crypto')
const { exec, execSync, spawn } = require('child_process')
const execP = util.promisify(exec)
const { readdir, cp, mkdir, rm, copyFile, readFile } = require('fs/promises')
const fs = require('fs')
const path = require('path')
const { resolve } = path
const cheloniaJSON = require('./chelonia.json')
const packageJSON = require('./package.json')

// =======================
// Global environment variables setup
//
// - Esbuild's `define` option allows to replace e.g. `process.env.VARIABLE`
// with its corresponding value at build-time, similar to C macros.
//
// See https://esbuild.github.io/api/#define
// =======================

// Not loading babel-register here since it is quite a heavy import and is not always used.
// We will rather load it later, and only if necessary.
// require('@babel/register')

const {
  DENO_DIR = path.join(process.cwd(), '.deno'),
  CI = '',
  LIGHTWEIGHT_CLIENT = 'true',
  MAX_EVENTS_AFTER = '',
  NODE_ENV = 'development',
  EXPOSE_SBP = '',
  ENABLE_UNSAFE_NULL_CRYPTO = 'false',
  UNSAFE_TRUST_ALL_MANIFEST_SIGNING_KEYS = 'false'
} = process.env

if (!['development', 'production'].includes(NODE_ENV)) {
  throw new TypeError(`Invalid NODE_ENV value: ${NODE_ENV}.`)
}
// Build the per-contract CONTRACTS_VERSION object from chelonia.json
const CONTRACTS_VERSION = Object.fromEntries(
  Object.entries(cheloniaJSON.contracts).map(([name, { version }]) => [name, version])
)
// In development, append a timestamp so that browsers will detect a new version
// and reload whenever the live server is restarted.
const APP_VERSION = packageJSON.version + (NODE_ENV === 'development' && process.argv[2] === 'dev' ? `@${new Date().toISOString()}` : '')

// Make version info available to subprocesses.
Object.assign(process.env, { APP_VERSION })
// Make some important runtime variables available to subprocesses
Object.assign(process.env, { DENO_DIR, NODE_ENV })

const distDir = 'dist'
const distAssets = `${distDir}/assets`
const distCSS = `${distDir}/assets/css`
const distContracts = `${distDir}/contracts`
const distJS = `${distDir}/assets/js`
const srcDir = 'frontend'
const serviceWorkerDir = `${srcDir}/controller/serviceworkers`
const contractsDir = `${srcDir}/model/contracts`
const mainSrc = path.join(srcDir, 'main.ts')
const manifestJSON = path.join(contractsDir, 'manifests.json')

const development = NODE_ENV === 'development'
const production = !development

const isValidPort = (port) => {
  // Using `isNaN` because port could be string. `Number.isInteger` won't work
  // without casting.
  return !Number.isNaN(port) && port >= 1024 && port <= 65535
}

module.exports = (grunt) => {
  require('load-grunt-tasks')(grunt)

  const GI_GIT_VERSION = process.env.CI ? process.env.APP_VERSION : execSync('git describe --dirty').toString('utf8').trim()
  Object.assign(process.env, { GI_GIT_VERSION })

  // Ensure API_PORT and API_URL envars are defined and available to subprocesses.
  ;(function defineApiEnvars () {
    const API_PORT = Number.parseInt(grunt.option('port') ?? process.env.API_PORT ?? '8000', 10)

    if (!isValidPort(API_PORT)) {
      throw new RangeError(`Invalid API_PORT value: ${API_PORT}.`)
    }
    process.env.API_PORT = String(API_PORT)
    if (!process.env.API_URL) {
      process.env.API_URL = 'http://127.0.0.1:' + API_PORT
    }
  })()

  // Helper functions

  function pick (o, props) {
    const x = {}
    for (const k of props) { x[k] = o[k] }
    return x
  }

  const clone = o => JSON.parse(JSON.stringify(o))

  async function execWithErrMsg (cmd, errMsg) {
    try {
      const { stdout } = await execP(cmd, {
      // this is needed to get it to work in certain Windows environments
        shell: process.env.SHELL || '/bin/sh'
      })
      return { stdout }
    } catch (e) {
      console.error(chalk`{red ${errMsg}:}`, e.stderr)
      throw new Error(errMsg)
    }
  }

  // `chel serve` reads `appVersion` from chelonia.json, but the release version
  // lives in package.json. Copy it over so the two cannot drift apart (#3184).
  function syncAppVersion () {
    if (cheloniaJSON.appVersion === packageJSON.version) return
    cheloniaJSON.appVersion = packageJSON.version
    fs.writeFileSync('chelonia.json', JSON.stringify(cheloniaJSON, null, 2) + '\n', 'utf8')
    console.log(chalk.green('updated chelonia.json "appVersion" to:'), packageJSON.version)
  }

  function warnIfNotProduction (reason) {
    if (production) return
    grunt.log.warn(chalk.bold.yellow(`⚠️  You should probably run with NODE_ENV=production.${reason ? ` ${reason}` : ''}`))
  }

  // `process.env.CI` is compiled into the app and contract bundles (see
  // `define` below), so a build with it set contains test-only code.
  function failIfCI (task, consequence) {
    if (!CI) return
    grunt.fail.fatal([
      `grunt ${task}: refusing to run while the CI environment variable is set (CI=${JSON.stringify(CI)}).`,
      'The build compiles process.env.CI into the app and contract code. With CI set, the code',
      "includes test-only code (for example the 'gi.contracts/group/forceDistributionDate' action).",
      consequence,
      'To fix this, unset CI and run the command again, for example:',
      `  env -u CI NODE_ENV=production grunt ${process.argv.slice(2).join(' ')}`,
      'Setting it to an empty value (CI=) also works.'
    ].join('\n'))
  }

  // `filter` is '--all', a contract short name (e.g. 'chatroom'), a full SBP
  // name (e.g. 'gi.contracts/chatroom') or a manifest path. Unset means all.
  function matchesPinFilter (shortName, filter) {
    return !filter || filter === '--all' ||
      filter === shortName ||
      filter === `gi.contracts/${shortName}` ||
      path.basename(filter).startsWith(`${shortName}.`)
  }

  // Set by `grunt pin` to the filter of the contracts it is about to pin.
  let pinFilter = null

  // The version stamped into a freshly built contract manifest. Each contract
  // keeps its own version from chelonia.json, not the app version. `chel pin`
  // rejects a manifest whose version differs from the pin version, so the
  // contracts being pinned (and contracts never pinned) get the app version.
  function manifestVersion (shortName) {
    if (pinFilter !== null && matchesPinFilter(shortName, pinFilter)) return packageJSON.version
    return cheloniaJSON.contracts[`gi.contracts/${shortName}`]?.version ?? packageJSON.version
  }

  // In production, a contract that is not being pinned and whose bundles are
  // byte-identical to its pinned copy must ship the pinned manifest. Signing
  // it again with another key.json gives a different manifest under the same
  // version, and clients that already trust the old signing key reject it.
  // Development builds always sign with key.json for the same reason: after a
  // contract edit in `grunt dev`, clients that trusted the pinned key first
  // would reject the locally signed manifest.
  async function unchangedPinnedManifest (dir, shortName) {
    if (development || (pinFilter !== null && matchesPinFilter(shortName, pinFilter))) return null
    const pinned = cheloniaJSON.contracts[`gi.contracts/${shortName}`]
    if (!pinned || !fs.existsSync(pinned.path)) return null
    for (const file of [`${shortName}.js`, `${shortName}-slim.js`]) {
      const pinnedFile = path.join(path.dirname(pinned.path), file)
      if (!fs.existsSync(pinnedFile) || !(await readFile(`${dir}/${file}`)).equals(await readFile(pinnedFile))) return null
    }
    return pinned.path
  }

  async function generateManifests (dir) {
    const keyFile = process.env.KEY_FILE || 'key.json'
    const pubKeyFile = process.env.PUB_KEY_FILE || 'key.pub.json'
    if (fs.existsSync(keyFile)) {
      grunt.log.writeln(chalk.underline(`Key file ${keyFile} exists, using that.`))
    } else {
      grunt.log.writeln(chalk.underline(`\nRunning 'chel keygen --pubout ${pubKeyFile} --out ${keyFile}'`))
      const { stdout } = await execWithErrMsg(`./node_modules/.bin/chel keygen --pubout ${pubKeyFile} --out ${keyFile}`)
      console.log(stdout)
    }
    grunt.log.writeln(chalk.underline("\nRunning 'chel manifest'"))
    const contractNames = (await readdir(dir))
      .filter(file => file.endsWith('-slim.js'))
      .map(file => file.slice(0, -'-slim.js'.length))
    for (const name of contractNames) {
      const pinnedManifest = await unchangedPinnedManifest(dir, name)
      if (pinnedManifest) {
        grunt.log.writeln(`${name} is unchanged since it was pinned, using ${pinnedManifest}`)
        await copyFile(pinnedManifest, `${dir}/${path.basename(pinnedManifest)}`)
        continue
      }
      const cmd = `./node_modules/.bin/chel manifest --name gi.contracts/${name} --contract-version ${manifestVersion(name)} --slim ${dir}/${name}-slim.js ${keyFile} ${dir}/${name}.js`
      grunt.log.writeln(cmd)
      const { stdout } = await execWithErrMsg(cmd, 'error generating manifests')
      console.log(stdout)
    }
  }

  async function deployAndUpdateMainSrc (manifestDir, dest) {
    grunt.log.writeln(chalk.underline("Running 'chel deploy'"))
    const { stdout } = await execWithErrMsg(`./node_modules/.bin/chel deploy ${dest ? `--url ${dest}` : ''} ${manifestDir}/*.manifest.json`, 'error deploying contracts')
    console.log(stdout)
    const r = /contracts\/([^.]+)\.(?:x|[\d.]+)\.manifest\.json:.*(zL7mM9d4Xb4.+)/g
    const manifests = Object.fromEntries(Array.from(stdout.replace(/\\/g, '/').matchAll(r), x => [`gi.contracts/${x[1]}`, x[2]]))
    if (Object.keys(manifests).length === 0) {
      throw new Error('deployAndUpdateMainSrc: failed to parse any manifest CIDs from chel deploy output')
    }
    fs.writeFileSync(manifestJSON, JSON.stringify({ manifests }, null, 2) + '\n', 'utf8')
    console.log(chalk.green('manifest JSON written to:'), manifestJSON, '\n')
  }

  async function genManifestsAndDeploy (dir, dest) {
    await generateManifests(dir)
    await deployAndUpdateMainSrc(dir, dest)
  }

  // Used by both the alias plugin and the Vue plugin.
  const aliasPluginOptions = {
    entries: {
      '@assets': './frontend/assets',
      '@common': './frontend/common',
      '@components': './frontend/views/components',
      '@containers': './frontend/views/containers',
      '@controller': './frontend/controller',
      '@model': './frontend/model',
      '@pages': './frontend/views/pages',
      '@svgs': './frontend/assets/svgs',
      '@utils': './frontend/utils',
      '@view-utils': './frontend/views/utils',
      '@views': './frontend/views',
      // The runtime-only version of Vue, which doesn't include the template compiler.
      // We don't need the compiler in the browser, because all templates are compiled at build time.
      'vue': './node_modules/@vue/compat/dist/vue.runtime.esm-bundler.js',
      '~': '.'
    }
  }

  // https://browsersync.io/docs/options
  const browserSyncOptions = {
    cors: true,
    files: [
      // Glob matching uses https://github.com/micromatch/picomatch
      `${distJS}/main.js`,
      `${distDir}/index.html`,
      `${distAssets}/**/*`,
      `${distCSS}/**/*`
    ],
    ghostMode: false,
    logLevel: grunt.option('debug') ? 'debug' : 'info',
    open: false,
    port: 3000,
    proxy: {
      target: process.env.API_URL,
      ws: true
    },
    reloadDelay: 100,
    reloadThrottle: 2000,
    tunnel: grunt.option('tunnel') && `gi${crypto.randomBytes(2).toString('hex')}`
  }

  // https://github.com/rollup/plugins/tree/master/packages/eslint#options
  const eslintOptions = {
    format: 'stylish',
    throwOnError: false,
    throwOnWarning: false
  }

  const puglintOptions = {}

  // https://github.com/sass/dart-sass#javascript-api
  const sassPluginOptions = {
    cache: false, // Enabling it causes an error: "Cannot read property 'resolveDir' of undefined".
    sourceMap: development, // This option has currently no effect.
    outputStyle: development ? 'expanded' : 'compressed',
    loadPaths: [
      resolve('./node_modules'),
      resolve('./frontend/assets/style') // So we can write `@import '_variables.scss';` in .vue <style> section.
    ],
    // This option has currently no effect, so I had to add at-import path aliasing in the Vue plugin.
    importer (url, previous, done) {
      // So we can write `@import '@assets/style/_variables.scss'` in the <style> section of .vue components too.
      return url.startsWith('@assets/')
        ? { file: resolve('./frontend/assets', url.slice('@assets/'.length)) }
        : null
    }
  }

  // https://github.com/stylelint/stylelint/blob/master/docs/user-guide/usage/node-api.md#options
  const stylelintOptions = {
    cache: true,
    config: require('./package.json').stylelint,
    formatter: 'string',
    syntax: 'scss',
    throwOnError: false,
    throwOnWarning: false
  }

  const svgInlineVuePluginOptions = {
    // This map's keys will be relative SVG file paths without leading dot,
    // while its values will be corresponding compiled JS strings.
    cache: new Map(),
    debug: false
  }

  const VIDEOJS_ELEMENTS = require('./frontend/views/utils/videojs-custom-elements-list.js')
  const vuePluginOptions = {
    aliases: {
      ...aliasPluginOptions.entries
    },
    // This map's keys will be relative Vue file paths without leading dot,
    // while its values will be corresponding compiled JS strings.
    cache: new Map(),
    // https://github.com/vuejs/core/blob/main/packages/compiler-core/src/options.ts
    compilerOptions: {
      comments: false,
      // For @vue/compat. Reference: https://v3-migration.vuejs.org/migration-build.html
      compatConfig: {
        MODE: 2,
        COMPILER_V_BIND_OBJECT_ORDER: false,
        COMPILER_V_BIND_SYNC: false,
        COMPILER_V_ON_NATIVE: false
      },
      // Reference: https://vuejs.org/guide/extras/web-components#skipping-component-resolution
      isCustomElement: tag => VIDEOJS_ELEMENTS.includes(tag)
    },
    debug: false,
    production
  }

  // Helper functions

  grunt.initConfig({
    pkg: grunt.file.readJSON('package.json'),

    checkDependencies: { this: { options: { install: true } } },

    clean: { dist: [`${distDir}/*`] },

    copy: {
      htmlFiles: {
        src: 'frontend/index.html',
        dest: `${distDir}/index.html`
      },
      assets: {
        cwd: 'frontend/assets',
        src: ['**/*', '!style/**', '!svgs/**'],
        dest: distAssets,
        expand: true
      },
      strings: {
        src: ['strings/*.json'],
        dest: distAssets,
        expand: true
      }
    },

    exec: {
      eslint: 'node ./node_modules/eslint/bin/eslint.js --cache "**/*.{js,ts,vue}"',
      gitconfig: 'git config --local include.path ../.gitconfig',
      puglint: '"./node_modules/.bin/pug-lint-vue" frontend/views',
      stylelint: 'node ./node_modules/stylelint/bin/stylelint.js --cache "frontend/assets/style/**/*.{css,sass,scss}" "frontend/views/**/*.vue"',
      typecheck: '"./node_modules/.bin/tsc" --noEmit',
      // Test files:
      // - anything in the `/test` folder, e.g. integration tests;
      // - anything that ends with `.test.js` or `.test.ts`, e.g. unit tests for SBP domains kept in the domain folder.
      // Both extensions are matched: a spec renamed to `.test.ts` would otherwise drop
      // out of this glob and stop running without anything failing.
      // The `--require` flag ensures custom Babel support in our test files.
      test: {
        cmd: 'node node_modules/mocha/bin/mocha --require ./scripts/mocha-helper.js --exit -R spec --bail "./{test/,!(node_modules|ignored|dist|historical|test)/**/}*.test.{js,ts}"',
        options: { env: { SKIP_DB_FS_CASE_SENSITIVITY_CHECK: 'true', ...process.env } }
      },
      chelDevDeploy: 'find contracts -iname "*.manifest.json" | xargs -r ./node_modules/.bin/chel deploy',
      chelProdDeploy: `find ${distContracts} -iname "*.manifest.json" | xargs -r ./node_modules/.bin/chel deploy`
    }
  })

  // -------------------------------------------------------------------------
  //  Grunt Tasks
  // -------------------------------------------------------------------------

  grunt.registerTask('copyAndMoveContracts', async function () {
    const done = this.async()

    // The freshly built contracts live as flat files directly under
    // `dist/contracts/` (e.g. `chatroom.js`, `chatroom-slim.js`,
    // `chatroom.<version>.manifest.json`). They need to be relocated into the
    // per-contract / per-version layout used by `chel serve` and `chel pin`:
    //   dist/contracts/<contractDirName>/<version>/<files>
    // where `<contractDirName>` is the same directory name used under the
    // top-level `contracts/` folder (e.g. `gi.contracts_chatroom`).
    //
    // We also copy every previously pinned version from `contracts/` into
    // `dist/contracts/` so the served `dist/` archive contains the full
    // history of pinned contracts.

    // Build a mapping from the short contract name (e.g. `chatroom`) to its
    // pinned directory name and version, derived from `chelonia.json`.
    // `name` in `chelonia.json` looks like `gi.contracts/chatroom`; the
    // matching on-disk directory is `gi.contracts_chatroom`.
    const contractInfoByShortName = Object.fromEntries(
      Object.entries(cheloniaJSON.contracts).map(([name, { version }]) => {
        const shortName = name.split('/').pop()
        const dirName = name.replace(/\//g, '_')
        return [shortName, { dirName, version }]
      })
    )

    // NOTE: the latest (just-built) version — move flat files into
    // `dist/contracts/<dirName>/<version>/`. Ensure the directory exists
    // since `dist/` is not version controlled and may not exist yet.
    await mkdir(distContracts, { recursive: true })
    for (const dirent of await readdir(distContracts, { withFileTypes: true })) {
      if (!dirent.isFile()) continue
      const fileName = dirent.name
      // The short contract name is the part of the filename before the first
      // `.` or `-` (e.g. `chatroom.js`, `chatroom-slim.js`,
      // `chatroom.2.8.0.manifest.json` all map to `chatroom`).
      const shortName = fileName.split(/[.-]/)[0]
      const info = contractInfoByShortName[shortName]
      if (!info) {
        throw new Error(`copyAndMoveContracts: unrecognized contract file in ${distContracts}: ${fileName}`)
      }
      const freshFile = `${distContracts}/${fileName}`
      const pinnedFile = `contracts/${info.dirName}/${info.version}/${fileName}`
      // In production, every file of an unchanged contract is byte-identical
      // to its pinned copy (generateManifests reuses the pinned manifest). If
      // one differs, the contract changed but was not pinned, and it would
      // ship labelled as the old version. Development builds always differ
      // because they include test-only code.
      if (production) {
        if (!fs.existsSync(pinnedFile)) {
          throw new Error(`copyAndMoveContracts: ${pinnedFile} is missing, so ${freshFile} cannot be checked against version ${info.version}. Restore the pinned copy from git, or pin the contract again: NODE_ENV=production grunt pin:${shortName}`)
        }
        if (!(await readFile(freshFile)).equals(await readFile(pinnedFile))) {
          throw new Error(`copyAndMoveContracts: ${freshFile} differs from ${pinnedFile}. The contract changed after version ${info.version} was pinned. Pin it first: NODE_ENV=production grunt pin:${shortName}`)
        }
      }
      const destDir = `${distContracts}/${info.dirName}/${info.version}`
      await mkdir(destDir, { recursive: true })
      await copyFile(freshFile, `${destDir}/${fileName}`)
      await rm(freshFile)
    }

    // NOTE: all previously pinned versions — mirror the
    // `contracts/<dirName>/<version>/` tree under `dist/contracts/`, skipping
    // the version that was just built (already written above).
    for (const dirent of await readdir('contracts', { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue
      const contractDirName = dirent.name
      const currentVersion = Object.values(contractInfoByShortName)
        .find(info => info.dirName === contractDirName)?.version
      for (const versionDir of await readdir(`contracts/${contractDirName}`, { withFileTypes: true })) {
        if (!versionDir.isDirectory()) continue
        if (versionDir.name === currentVersion) continue
        await cp(
          `contracts/${contractDirName}/${versionDir.name}`,
          `${distContracts}/${contractDirName}/${versionDir.name}`,
          { recursive: true }
        )
      }
    }

    done()
  })

  grunt.registerTask('chelDeploy', function () {
    grunt.task.run([production ? 'exec:chelProdDeploy' : 'exec:chelDevDeploy'])
  })

  let child
  grunt.registerTask('backend:launch', '[internal]', function () {
    // `chel serve` reads `appVersion`, and `grunt serve` does not run `build`.
    syncAppVersion()
    const done = this.async() // Tell Grunt we're async.
    grunt.log.writeln('backend: forking...')
    grunt.log.writeln(chalk.underline('\nRunning \'chel serve\''))
    const redirectOutput = (data) => {
      grunt.log.write(data)
    }
    let pinoPrettyAvailable = !production
    const pinoPrettyChild = production ? null : spawn('./node_modules/.bin/pino-pretty', ['--colorize'])
    pinoPrettyChild?.stdout.on('data', redirectOutput)
    pinoPrettyChild?.stderr.on('data', redirectOutput)
    pinoPrettyChild?.on('error', (err) => {
      grunt.log.error(`pino-pretty failed to spawn: ${err.message}`.bold)
      pinoPrettyAvailable = false
    })
    const output = production
      ? redirectOutput
      : (data) => {
          if (pinoPrettyAvailable) {
            pinoPrettyChild.stdin.write(data)
          } else {
            redirectOutput(data)
          }
        }
    const proc = spawn('./node_modules/.bin/chel',
      production
        ? ['serve', '--app-manifest', 'chelonia.json', '--manifests-dir', 'contracts', 'dist']
        : ['serve', '--dev', '--app-manifest', 'chelonia.json', '--manifests-dir', 'dist/contracts', 'dist']
    )
    proc.stdout.on('data', output)
    proc.stderr.on('data', output)
    proc.on('error', (err) => {
      grunt.log.error(`chel serve failed to spawn: ${err.message}`.bold)
      process.exit(1)
    })
    proc.on('close', (rc) => {
      if (child === proc) child = undefined
      if (rc) {
        grunt.log.error(`'chel serve' exited with error code: ${rc}`.bold)
      }
      // `chel serve` reports fatal errors (e.g. a bad or incomplete chel.toml)
      // on stderr, which we pipe through pino-pretty. Killing pino-pretty (or
      // exiting) before it has echoed that output discards the only
      // explanation of the failure, so give it a chance to drain first.
      if (!pinoPrettyChild) {
        if (rc) process.exit(rc)
        return
      }
      // Watchdog: if pino-pretty never exits on its own, don't hang grunt.
      // Unref'd so it can only fire while the live child keeps the loop open.
      const drainWatchdog = setTimeout(() => pinoPrettyChild.kill('SIGKILL'), 2000)
      drainWatchdog.unref()
      pinoPrettyChild.once('close', () => {
        clearTimeout(drainWatchdog)
        if (rc) process.exit(rc)
      })
      pinoPrettyChild.stdin.end()
    })
    child = proc
    done()
  })

  grunt.registerTask('build', function () {
    syncAppVersion()
    const esbuild = this.flags.watch ? 'esbuild:watch' : 'esbuild'

    if (!grunt.option('skipbuild')) {
      const lintTasks = ['exec:eslint', 'exec:typecheck', 'exec:puglint', 'exec:stylelint']

      grunt.task.run([
        ...(this.flags.skiplint ? [] : lintTasks),
        'clean', 'copy', esbuild
      ])
    }
  })

  grunt.registerTask('cypress', function () {
    const cypress = require('cypress')
    const done = this.async()
    const command = grunt.option('browser') === 'debug' ? 'open' : 'run'

    // https://docs.cypress.io/guides/guides/module-api.html
    const options = {
      run: {
        headed: grunt.option('browser') === true,
        ...(process.env.CYPRESS_RECORD_KEY && {
          record: true,
          key: process.env.CYPRESS_RECORD_KEY,
          parallel: true,
          // Cypress Cloud uses the ciBuildId to group machines together for a single attempt, so this should be a unique value for every single workflow execution.
          ciBuildId: process.env.RUN_ID
        })
      },
      open: {
        // add cypress.open() options here
      }
    }[command]
    grunt.log.writeln(`cypress: running in "${command}" mode...`)
    cypress[command]({
      config: { baseUrl: process.env.API_URL },
      // Exclude some spec files for CI runs
      // group-large|group-proposals are excluded because they take
      // comparatively long
      ...process.env.CI && { spec: 'test/cypress/integration/!(group-large|group-proposals).spec.js' },
      ...options
    })
      .then(r => done(r.totalFailed === 0)).catch(done)
  })

  grunt.registerTask('_pin', async function (filter) {
    // a task internally executed in 'pin' task below
    const done = this.async()
    const version = packageJSON.version

    try {
      const entries = await fs.promises.readdir(distContracts, { withFileTypes: true })
      const manifests = entries.filter(e => e.isFile() && e.name.endsWith('.manifest.json'))
      const matches = manifests.filter(entry => matchesPinFilter(entry.name.split('.')[0], filter))
      if (matches.length === 0) {
        throw new Error(`grunt pin: no contract matches '${filter}'`)
      }
      for (const entry of matches) {
        await execWithErrMsg(`./node_modules/.bin/chel pin ${grunt.option('overwrite') ? '--overwrite' : ''} ${path.join(distContracts, entry.name)} ${version}`, 'error pinning contract')
        console.log(chalk`{green Version} {bold ${version}} {green pinned} ${entry.name}`)
      }
      done()
    } catch (e) {
      done(e)
    }
  })

  grunt.registerTask('pin', function () {
    // Usage:
    //   grunt pin                       → print usage and exit
    //   grunt pin --all                 → bump appVersion and pin every contract
    //   grunt pin --none                → bump appVersion only (no pinning)
    //   grunt pin:<contract>            → bump appVersion and pin only <contract>
    //
    // In every "doing-something" variant, `appVersion` in chelonia.json is set
    // to the `version` field from package.json. Only the contracts being pinned
    // get that version. The others keep the version they were last pinned at
    // (see follow-up issue #3129).
    const arg = this.args[0]
    const all = grunt.option('all')
    const none = grunt.option('none')

    if (!arg && !all && !none) {
      grunt.log.writeln('Usage:')
      grunt.log.writeln('  grunt pin --all              Pin all contracts to the current app version')
      grunt.log.writeln('  grunt pin --none             Update appVersion only; do not pin any contract')
      grunt.log.writeln('  grunt pin:<contract>         Pin only the named contract (e.g. grunt pin:chatroom)')
      grunt.log.writeln('')
      grunt.log.writeln(`Current appVersion: ${cheloniaJSON.appVersion}`)
      grunt.log.writeln(`Target  appVersion: ${packageJSON.version} (from package.json)`)
      return
    }

    failIfCI('pin', 'The contract hashes differ from a normal build, and pinned contracts can never be changed.')

    // Normally `build` copies the version; `--none` skips the build, so copy it
    // here too. We always make a new app version even if only the contracts
    // changed, since the app needs to track the latest contract manifest CIDs.
    syncAppVersion()

    if (none) {
      console.log(chalk.green('--none specified: skipping contract pinning'))
      return
    }

    warnIfNotProduction('Contracts built in development mode include test-only code, and pinned contracts can never be changed.')

    // note: there is no way to catch exceptions thrown by grunt.task.run, not even by
    // registering handlers for 'unhandledRejection' or 'uncaughtException'
    pinFilter = all ? '--all' : arg
    grunt.task.run(['build', `_pin:${pinFilter}`])
  })

  grunt.registerTask('deploy', function () {
    warnIfNotProduction()
    if (production) failIfCI('deploy', 'A production release must not contain it.')
    grunt.task.run(['checkDependencies', 'build', 'copyAndMoveContracts'])
  })
  grunt.registerTask('serve', function () {
    warnIfNotProduction()
    // NOTE: here we want to call 'exec:chelProdDeploy', not 'chelDeploy', so that the frontend
    // contract manifests match the ones that are the dist archive. We do this in both production
    // and development environments to make sure they match when serving the site using grunt serve.
    grunt.task.run(['exec:chelProdDeploy', 'backend:launch', 'keepalive'])
  })

  grunt.registerTask('default', ['dev'])
  grunt.registerTask('dev', ['exec:gitconfig', 'checkDependencies', 'chelDeploy', 'build:watch', 'backend:launch', 'keepalive'])

  // --------------------
  // - Our esbuild task
  // --------------------

  grunt.registerTask('esbuild', async function () {
  // https://esbuild.github.io/api/
    const esbuildOptionBags = {
    // Native options that are shared between our esbuild tasks.
      default: {
        bundle: true,
        chunkNames: '[name]-[hash]-cached',
        define: {
          'process.env.CI': `'${CI}'`,
          'process.env.CONTRACTS_VERSION': JSON.stringify(CONTRACTS_VERSION),
          'process.env.APP_VERSION': `'${APP_VERSION}'`,
          'process.env.GI_GIT_VERSION': `'${GI_GIT_VERSION}'`,
          'process.env.LIGHTWEIGHT_CLIENT': `'${LIGHTWEIGHT_CLIENT}'`,
          'process.env.MAX_EVENTS_AFTER': `'${MAX_EVENTS_AFTER}'`,
          'process.env.NODE_ENV': `'${NODE_ENV}'`,
          'process.env.EXPOSE_SBP': `'${EXPOSE_SBP}'`,
          'process.env.ENABLE_UNSAFE_NULL_CRYPTO': `'${ENABLE_UNSAFE_NULL_CRYPTO}'`,
          'process.env.UNSAFE_TRUST_ALL_MANIFEST_SIGNING_KEYS': `'${UNSAFE_TRUST_ALL_MANIFEST_SIGNING_KEYS}'`,
          // Vue's build flags. esbuild replaces each name with its value while bundling, so code for features
          // that are turned off can be dropped from the production bundle.
          // Reference: https://vuejs.org/api/compile-time-flags.html
          '__VUE_OPTIONS_API__': 'true', // Support for `data()`, `methods`, `computed` etc., which our components use.
          '__VUE_PROD_DEVTOOLS__': 'false', // Vue DevTools in production builds.
          '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false' // Detailed server-side rendering warnings in production builds.
        },
        external: ['crypto', '*.eot', '*.ttf', '*.woff', '*.woff2'],
        format: 'esm',
        loader: {
          '.eot': 'file',
          '.ttf': 'file',
          '.woff': 'file',
          '.woff2': 'file'
        },
        minifyIdentifiers: production,
        minifySyntax: production,
        minifyWhitespace: production,
        outdir: distJS,
        sourcemap: true,
        // Warning: split mode has still a few issues. See https://github.com/okTurtles/group-income/pull/1196
        splitting: !grunt.option('no-chunks')
      },
      // Native options used when building the main entry point.
      main: {
        assetNames: '../css/[name]',
        entryPoints: [mainSrc]
      },
      // Native options used when building our service worker(s).
      serviceWorkers: {
        entryPoints: ['./frontend/controller/serviceworkers/sw-primary.ts']
      }
    }
    esbuildOptionBags.contracts = {
      ...pick(clone(esbuildOptionBags.default), [
        'define', 'bundle'
      ]),
      // Format must be 'iife' because we don't want 'import' in the output
      format: 'iife',
      // banner: {
      //   js: 'import { createRequire as topLevelCreateRequire } from "module"\nconst require = topLevelCreateRequire(import.meta.url)'
      // },
      splitting: false,
      outdir: distContracts,
      entryPoints: [`${contractsDir}/group.ts`, `${contractsDir}/chatroom.ts`, `${contractsDir}/identity.ts`],
      external: ['@sbp/sbp']
    }
    // prevent contract hash from changing each time we build them
    esbuildOptionBags.contracts.define['process.env.APP_VERSION'] = "'x.x.x'"
    esbuildOptionBags.contractsSlim = clone(esbuildOptionBags.contracts)
    esbuildOptionBags.contractsSlim.entryNames = '[name]-slim'
    esbuildOptionBags.contractsSlim.external = ['@common/common.js', '@sbp/sbp']

    // Additional options which are not part of the esbuild API.
    const esbuildOtherOptionBags = {
      main: {
      // Our `index.html` file is designed to load its CSS from `dist/assets/css`;
      // however, esbuild outputs `main.css` and `main.css.map` along `main.js`,
      // making a post-build copying operation necessary.
        postoperation: async ({ fileEventName, filePath } = {}) => {
        // Only after a fresh build or a rebuild caused by a CSS file event.
          if (!fileEventName || ['.css', '.sass', '.scss'].includes(path.extname(filePath))) {
            await copyFile(`${distJS}/main.css`, `${distCSS}/main.css`)
            if (development) {
              await copyFile(`${distJS}/main.css.map`, `${distCSS}/main.css.map`)
            }
          }
        }
      }
    }

    const done = this.async()
    const createAliasPlugin = require('./scripts/esbuild-plugins/alias-plugin.js')
    const aliasPlugin = createAliasPlugin(aliasPluginOptions)
    const sassPlugin = require('esbuild-sass-plugin').sassPlugin(sassPluginOptions)
    const svgPlugin = require('./scripts/esbuild-plugins/vue-inline-svg-plugin.js')(svgInlineVuePluginOptions)
    const vuePlugin = require('./scripts/esbuild-plugins/vue-plugin.js')(vuePluginOptions)
    const { createEsbuildTask } = require('./scripts/esbuild-commands.js')
    const defaultPlugins = [aliasPlugin]

    const buildMain = createEsbuildTask({
      ...esbuildOptionBags.default,
      ...esbuildOptionBags.main,
      plugins: [...defaultPlugins, sassPlugin, svgPlugin, vuePlugin]
    }, esbuildOtherOptionBags.main)

    const buildServiceWorkers = createEsbuildTask({
      ...esbuildOptionBags.default,
      ...esbuildOptionBags.serviceWorkers,
      plugins: defaultPlugins
    })
    const buildContracts = createEsbuildTask({
      ...esbuildOptionBags.contracts, plugins: defaultPlugins
    })
    const buildContractsSlim = createEsbuildTask({
      ...esbuildOptionBags.contractsSlim, plugins: defaultPlugins
    })

    // First build the contracts, since genManifestsAndDeploy needs them. Then
    // build the bundles: the service worker imports manifests.json.
    await Promise.all([buildContracts.run(), buildContractsSlim.run()])
      .then(() => genManifestsAndDeploy(distContracts))
      .then(() => Promise.all([buildMain.run(), buildServiceWorkers.run()]))
      .catch(error => {
        grunt.log.error(error.message)
        process.exit(1)
      })

    if (!this.flags.watch) {
      // One-shot build: nothing will rebuild, so let go of the esbuild service
      // instead of leaving it running for the rest of the grunt session.
      await Promise.all(
        [buildContracts, buildContractsSlim, buildMain, buildServiceWorkers].map(task => task.dispose())
      )
      return done()
    }
    const eslint = require('./scripts/esbuild-plugins/utils.js').createEslinter(eslintOptions)
    const puglint = require('./scripts/esbuild-plugins/utils.js').createPuglinter(puglintOptions)
    const stylelint = require('./scripts/esbuild-plugins/utils.js').createStylelinter(stylelintOptions)
    const { chalkFileEvent, chalkLintingTime } = require('./scripts/esbuild-plugins/utils.js')

    // BrowserSync setup.
    const browserSync = require('browser-sync').create('esbuild')

    // If there is port override, use it.
    const portOverride = grunt.option('browsersync-port') || process.env.BROWSER_SYNC_PORT
    if (portOverride && isValidPort(portOverride)) {
      browserSyncOptions.port = Number(portOverride)
    }

    browserSync.init(browserSyncOptions)

    ;[
      [['Gruntfile.js'], [eslint]],
      [['frontend/**/*.html'], ['copy']],
      [['frontend/**/*.{js,ts}'], [eslint]],
      [['frontend/assets/{fonts,images}/**/*'], ['copy']],
      [['frontend/assets/style/**/*.scss'], [stylelint]],
      [['frontend/assets/svgs/**/*.svg'], []],
      [['frontend/views/**/*.vue'], [puglint, stylelint, eslint]]
    ].forEach(([globs, tasks]) => {
      globs.forEach(glob => {
        browserSync.watch(glob, { ignoreInitial: true }, async (fileEventName, filePath) => {
          const extension = path.extname(filePath)
          grunt.log.writeln(chalkFileEvent(fileEventName, filePath))

          if (fileEventName === 'add' || fileEventName === 'change') {
            // Read and lint the changed file.
            const code = await readFile(filePath, 'utf8')
            const linters = tasks.filter(task => typeof task === 'object')
            const lintingStartMs = Date.now()

            await Promise.all(linters.map(linter => linter.lintCode(code, filePath)))
              // Don't crash the Grunt process on lint errors.
              .catch(() => {})

            // Log the linting time, formatted with Chalk.
            grunt.log.writeln(chalkLintingTime(Date.now() - lintingStartMs, linters, [filePath]))
          }

          if (fileEventName === 'change' || fileEventName === 'unlink') {
            // Remove the corresponding plugin cache entry, if any.
            if (extension === '.svg') {
              svgInlineVuePluginOptions.cache.delete(filePath)
            } else if (extension === '.vue') {
              vuePluginOptions.cache.delete(filePath)
            }
            // Clear the whole Vue plugin cache if a Sass or SVG file was
            // changed since some compiled Vue files might include it.
            if (['.sass', '.scss', '.svg'].includes(extension)) {
              vuePluginOptions.cache.clear()
            }
          }
          // Only rebuild the entry points that can include the changed file.
          try {
            if (filePath.startsWith(serviceWorkerDir)) {
              await buildServiceWorkers.run({ fileEventName, filePath })
            } else if (/^(frontend|shared)[/\\]/.test(filePath)) {
              if (filePath.startsWith(contractsDir)) {
                await buildContracts.run({ fileEventName, filePath })
                await buildContractsSlim.run({ fileEventName, filePath })
                await genManifestsAndDeploy(distContracts, process.env.API_URL)
              }
              // The service worker also bundles much of frontend/ that main.js
              // does not, e.g. controller/actions/ and setupChelonia.js (which
              // imports the manifests.json that genManifestsAndDeploy rewrites).
              await Promise.all([
                buildMain.run({ fileEventName, filePath }),
                buildServiceWorkers.run({ fileEventName, filePath })
              ])
            } else {
              grunt.log.error('no builder defined for path:', filePath)
            }
          } catch (error) {
            grunt.log.error(error.message)
          }
          grunt.task.run(tasks.filter(task => typeof task === 'string'))
          grunt.task.run(['keepalive'])

          // Allow the task queue to move forward.
          killKeepAlive && killKeepAlive()
        })
      })
    })
    grunt.log.writeln(chalk`{green browsersync:} setup done!`)
    done()
  })

  let killKeepAlive = null
  grunt.registerTask('keepalive', function () {
    // This keeps grunt running after other async tasks have completed.
    killKeepAlive = this.async()
  })

  grunt.registerTask('test', ['build', 'chelDeploy', 'backend:launch', 'exec:test', 'cypress'])
  grunt.registerTask('test:unit', ['backend:launch', 'exec:test'])
  grunt.registerTask('test:cypress', ['build', 'chelDeploy', 'backend:launch', 'cypress'])

  // CI-specific test tasks - splitting linting/unit tests and cypress separately to use parallel mode in Cypress Cloud.
  // It's not possible for different jobs in a GHA workflow to share a session. So both tasks still need to repeat build/back-end setup steps.
  grunt.registerTask('ci-test:unit', ['build', 'chelDeploy', 'backend:launch', 'exec:test'])
  grunt.registerTask('ci-test:cypress', ['build:skiplint', 'chelDeploy', 'backend:launch', 'cypress'])
  // -------------------------------------------------------------------------
  //  Process event handlers
  // -------------------------------------------------------------------------

  process.on('exit', () => {
    // Note: 'beforeExit' doesn't work.
    // In cases where 'watch' fails while child (server) is still running
    // we will exit and child will continue running in the background.
    // This can happen, for example, when running two GIS instances via
    // the PORT_SHIFT envar. If grunt-contrib-watch livereload process
    // cannot bind to the port for some reason, then the parent process
    // will exit leaving a dangling child server process.
    if (child) {
      grunt.log.writeln('Quitting dangling child!')
      child.kill('SIGKILL')
    }
  })

  process.on('uncaughtException', (err) => {
    console.error('[gruntfile] Unhandled exception:', err, err.stack)
    process.exit(1)
  })

  process.on('unhandledRejection', (reason, p) => {
    console.error('[gruntfile] Unhandled promise rejection:', p, 'reason:', reason.message, reason.stack)
    process.exit(1)
  })
}
