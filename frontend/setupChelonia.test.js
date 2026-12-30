'use strict'
/* eslint-env mocha */

// Regression tests for Chelonia state changes made while the service worker
// (SW) starts up being lost when the SW is stopped. Because of that, the
// "Less than 1 week left" notification was shown again on every SW cold start
// (https://github.com/okTurtles/group-income/issues/3158).
// Also, the SW's pubsub reconnection rules (`reconnectionPolicy.ts`), as wired
// by setupChelonia.ts and sw-primary.ts: the connection options, the pause
// while no page is open and the restart when a page opens.
// Also, the server's own messages to the user (serverMessages.ts, push.ts).
//
// Each SW lifetime runs the real SW script (sw-primary.ts, which calls
// setupChelonia.ts) in a new worker thread, so that every cold start begins
// with fresh modules and globals, like a real SW does. The worker is then
// terminated without any shutdown hook, like browsers do with idle SWs.
// Only the environment is simulated: IndexedDB (file-backed, so that stored
// data survives across lifetimes), the SW global scope, an unreachable server
// and no focused window (so notifications are shown natively). By default,
// there is no window at all; the reconnection tests can add hidden ones.
//
// This file is both the test (main thread) and the code run by the workers.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const v8 = require('node:v8')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

const ROOT = path.resolve(__dirname, '..')
const ALICE = 'zIdentityAliceXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
const BOB = 'zIdentityBobXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
const GROUP = 'zGroupXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
const DAY = 24 * 60 * 60 * 1000

// ---------------------------------------------------------------------------
// Worker side
// ---------------------------------------------------------------------------

// The subset of IndexedDB used by frontend/model/localforage.ts, with one file
// per database. A write is durable as soon as it's made, and values are cloned
// when `put` is called using the same algorithm as IndexedDB (structured
// clone), so values that can't be stored throw like they would in a browser.
const createFakeIndexedDB = (dir, onPut) => {
  const fileFor = (name) => path.join(dir, encodeURIComponent(name) + '.idb')
  const load = (name) => {
    const file = fileFor(name)
    return fs.existsSync(file) ? v8.deserialize(fs.readFileSync(file)) : { version: 0, stores: {} }
  }
  const persist = (name, data) => {
    const file = fileFor(name)
    fs.writeFileSync(file + '.tmp', v8.serialize(data))
    fs.renameSync(file + '.tmp', file)
  }
  const later = (fn) => setTimeout(fn, 1)

  const makeDb = (name, data) => ({
    get version () { return data.version },
    objectStoreNames: { contains: (storeName) => Object.prototype.hasOwnProperty.call(data.stores, storeName) },
    createObjectStore (storeName) {
      data.stores[storeName] = data.stores[storeName] || {}
      persist(name, data)
    },
    transaction (storeNames, mode) {
      const tx = {}
      let pending = 0
      const done = () => { if (--pending === 0) later(() => tx.oncomplete?.()) }
      const request = (fn) => {
        const req = {}
        let result, error
        pending++
        try { result = fn() } catch (e) { error = e }
        later(() => {
          if (error) {
            req.error = error
            req.onerror?.({ target: req })
            tx.onerror?.({ target: req })
          } else {
            req.result = result
            req.onsuccess?.({ target: req })
          }
          done()
        })
        return req
      }
      tx.objectStore = (storeName) => {
        const write = (fn) => {
          if (mode !== 'readwrite') throw new Error('ReadOnlyError')
          fn()
          persist(name, data)
        }
        return {
          get: (key) => request(() => {
            const raw = data.stores[storeName][key]
            return raw === undefined ? undefined : v8.deserialize(raw)
          }),
          getAllKeys: () => request(() => Object.keys(data.stores[storeName])),
          put (value, key) {
            const raw = v8.serialize(value)
            return request(() => {
              write(() => { data.stores[storeName][key] = raw })
              onPut(key, value)
            })
          },
          delete: (key) => request(() => write(() => { delete data.stores[storeName][key] })),
          clear: () => request(() => write(() => { data.stores[storeName] = {} }))
        }
      }
      return tx
    }
  })

  return {
    open (name, version) {
      const req = {}
      later(() => {
        const data = load(name)
        const db = makeDb(name, data)
        if ((version !== undefined && version > data.version) || data.version === 0) {
          data.version = version ?? 1
          persist(name, data)
          req.onupgradeneeded?.({ target: { result: db } })
        }
        req.onsuccess?.({ target: { result: db } })
      })
      return req
    }
  }
}

// Loads frontend modules like the build does: the project's Babel config and
// the esbuild path aliases from Gruntfile.js.
const registerFrontendModules = () => {
  // babel-plugin-root-import resolves `~/` from here
  global.rootPath = ROOT
  require('@babel/register')({
    cwd: ROOT,
    cache: false,
    extensions: ['.js', '.ts'],
    only: [path.join(ROOT, 'frontend')],
    plugins: [
      ['module-resolver', {
        root: [ROOT],
        alias: {
          '@assets': path.join(ROOT, 'frontend/assets'),
          '@common': path.join(ROOT, 'frontend/common'),
          '@components': path.join(ROOT, 'frontend/views/components'),
          '@containers': path.join(ROOT, 'frontend/views/containers'),
          '@controller': path.join(ROOT, 'frontend/controller'),
          '@model': path.join(ROOT, 'frontend/model'),
          '@pages': path.join(ROOT, 'frontend/views/pages'),
          '@svgs': path.join(ROOT, 'frontend/assets/svgs'),
          '@utils': path.join(ROOT, 'frontend/utils'),
          '@view-utils': path.join(ROOT, 'frontend/views/utils'),
          '@views': path.join(ROOT, 'frontend/views')
        }
      }]
    ]
  })

  // `manifests.json` is generated by `grunt build`. No contract code runs here
  // (the server is unreachable), so an empty list is enough.
  const Module = require('node:module')
  const manifestsFile = path.join(ROOT, 'frontend/model/contracts/manifests.json')
  const resolveFilename = Module._resolveFilename
  Module._resolveFilename = function (request, ...args) {
    if (request.endsWith('model/contracts/manifests.json')) return manifestsFile
    return resolveFilename.call(this, request, ...args)
  }
  const manifests = new Module(manifestsFile)
  manifests.filename = manifestsFile
  manifests.loaded = true
  manifests.exports = { manifests: {} }
  require.cache[manifestsFile] = manifests
}

const setUpServiceWorkerScope = ({ idbDir, onPut, onNotification, messageListeners, pushListeners, pages = 0 }) => {
  // The app's logs aren't relevant to the test results
  const noop = () => {}
  globalThis.console = Object.fromEntries(Object.keys(console).map((k) => [k, noop]))
  // In a SW, an unhandled rejection is only logged
  process.on('unhandledRejection', noop)
  Object.assign(process.env, { APP_VERSION: '0.0.0-test', LIGHTWEIGHT_CLIENT: 'true', NODE_ENV: 'production' })

  globalThis.self = globalThis
  globalThis.WorkerGlobalScope = function WorkerGlobalScope () {}
  self.indexedDB = createFakeIndexedDB(idbDir, onPut)
  self.location = new URL('http://127.0.0.1:1/assets/js/sw-primary.js?routerBase=&standalone=0')
  self.addEventListener = (type, fn) => {
    if (type === 'message') messageListeners.push(fn)
    if (type === 'push') pushListeners.push(fn)
  }
  self.skipWaiting = () => Promise.resolve()
  self.Notification = function Notification () {}
  // Open pages (window clients), none of them focused
  const windows = Array.from({ length: pages }, (_, i) => ({
    id: `page-${i + 1}`,
    type: 'window',
    url: 'http://127.0.0.1:1/app/',
    focused: false,
    visibilityState: 'hidden',
    postMessage () {},
    navigate: () => Promise.resolve()
  }))
  self.clients = {
    matchAll: () => Promise.resolve(windows.slice()),
    claim: () => Promise.resolve(),
    get: () => Promise.resolve(undefined)
  }
  self.registration = {
    showNotification: (title, { body, tag } = {}) => {
      onNotification({ title, body, tag })
      return Promise.resolve()
    },
    unregister: () => Promise.resolve(true)
  }
}

const loadSbp = () => {
  const sbp = require('@sbp/sbp').default
  require('@sbp/okturtles.data')
  require('@sbp/okturtles.events')
  require('@sbp/okturtles.eventqueue')
  return sbp
}

// A session in which Alice pledges in a group with a 30-day distribution period
// and Bob needs income, so Alice has payments to make. By default, the period
// ends in 3 days, so the "Less than 1 week left" notification is due.
const seed = async ({ daysIntoPeriod = 27 } = {}) => {
  const sbp = loadSbp()
  const { SETTING_CHELONIA_STATE, SETTING_CURRENT_USER } = require(path.join(ROOT, 'frontend/model/database.ts'))
  const { makeNotificationHash } = require(path.join(ROOT, 'frontend/model/notifications/utils.ts'))
  const { dateToPeriodStamp, addTimeToDate } = require(path.join(ROOT, 'frontend/model/contracts/shared/time.ts'))

  const now = new Date()
  const currentPeriod = dateToPeriodStamp(addTimeToDate(now, -daysIntoPeriod * DAY))
  const joinedDate = addTimeToDate(now, -90 * DAY).toISOString()
  // Already shown, so that it isn't due
  const newPeriodNotification = {
    title: 'Group',
    body: 'A new distribution period has started. Please check Payment TODOs.',
    plaintextBody: 'A new distribution period has started. Please check Payment TODOs.',
    level: 'info',
    icon: 'coins',
    linkTo: '/payments',
    scope: 'group',
    data: { period: currentPeriod },
    groupID: GROUP,
    avatarUserID: ALICE,
    hash: makeNotificationHash({ groupID: GROUP, period: currentPeriod, creatorID: ALICE, memberType: 'pledger', type: 'NEW_DISTRIBUTION_PERIOD' }),
    timestamp: new Date(currentPeriod).getTime(),
    type: 'NEW_DISTRIBUTION_PERIOD'
  }
  await sbp('gi.db/settings/save', SETTING_CURRENT_USER, ALICE)
  await sbp('gi.db/settings/save', SETTING_CHELONIA_STATE, {
    loggedIn: { identityContractID: ALICE },
    contracts: {
      [ALICE]: { type: 'gi.contracts/identity', HEAD: 'zHeadAlice', height: 12, previousKeyOp: 'zKeyOpAlice', references: 1 },
      [BOB]: { type: 'gi.contracts/identity', HEAD: 'zHeadBob', height: 8, previousKeyOp: 'zKeyOpBob', references: 1 },
      [GROUP]: { type: 'gi.contracts/group', HEAD: 'zHeadGroup', height: 40, previousKeyOp: 'zKeyOpGroup', references: 1 }
    },
    [ALICE]: {
      attributes: { username: 'alice', displayName: 'Alice' },
      groups: { [GROUP]: { hasLeft: false, hash: 'zJoinHash', inviteSecretId: 'zInviteSecret' } }
    },
    [BOB]: { attributes: { username: 'bob', displayName: 'Bob' } },
    [GROUP]: {
      settings: {
        groupName: 'Group',
        mincomeAmount: 1000,
        mincomeCurrency: 'USD',
        distributionDate: currentPeriod,
        distributionPeriodLength: 30 * DAY,
        minimizeDistribution: true,
        proposals: {}
      },
      profiles: {
        [ALICE]: { status: 'active', joinedDate, incomeDetailsType: 'pledgeAmount', pledgeAmount: 300, nonMonetaryContributions: [] },
        [BOB]: { status: 'active', joinedDate, incomeDetailsType: 'incomeAmount', incomeAmount: 700, nonMonetaryContributions: [] }
      },
      paymentsByPeriod: { [currentPeriod]: { paymentsFrom: {} } },
      payments: {},
      proposals: {},
      chatRooms: {}
    },
    notifications: { items: [newPeriodNotification] },
    namespaceLookups: { alice: ALICE, bob: BOB },
    reverseNamespaceLookups: { [ALICE]: 'alice', [BOB]: 'bob' },
    secretKeys: {}
  })
}

// What a restarted SW would load
const readSavedState = () => {
  const sbp = loadSbp()
  const { SETTING_CHELONIA_STATE } = require(path.join(ROOT, 'frontend/model/database.ts'))
  return sbp('gi.db/settings/load', SETTING_CHELONIA_STATE)
}

// Moves the saved server messages into the past. Half a day ago was yesterday,
// like a message that came just before midnight.
const ageServerMessages = async (days) => {
  const sbp = loadSbp()
  const { SETTING_CHELONIA_STATE } = require(path.join(ROOT, 'frontend/model/database.ts'))
  const { makeNotificationHash } = require(path.join(ROOT, 'frontend/model/notifications/utils.ts'))
  const state = await readSavedState()
  const date = new Date(Date.now() - Math.ceil(days) * DAY).toISOString().slice(0, 10)
  for (const item of state.notifications.items) {
    if (item.type !== 'SERVER_MESSAGE') continue
    item.timestamp -= days * DAY
    item.hash = makeNotificationHash({ ...item.data, date, type: item.type })
  }
  await sbp('gi.db/settings/save', SETTING_CHELONIA_STATE, state)
}

// One SW lifetime: a cold start woken up by `wake`, until setup is done and
// state saves have settled.
const lifetime = async ({ wake, messageListeners, shown, stateWrites, language, stringsDelay }) => {
  const sbp = loadSbp()
  const { SETTING_CHELONIA_STATE } = require(path.join(ROOT, 'frontend/model/database.ts'))
  const { NEW_CHATROOM_SCROLL_POSITION } = require(path.join(ROOT, 'frontend/utils/events.js'))
  const deliver = (data) => {
    messageListeners.forEach((fn) => fn({ data, source: { id: 'tab', postMessage () {} } }))
  }
  if (language) serveStrings(language, stringsDelay)

  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  deliver({
    // The keep-alive ping sent by open tabs (service-worker.ts)
    ping: { type: 'ping' },
    // Sent by a tab when the user scrolls a chat (service-worker.ts)
    scroll: { type: 'event', subtype: NEW_CHATROOM_SCROLL_POSITION, data: [{ chatRoomID: 'zChatRoom', messageHash: 'zMessage' }] }
  }[wake])

  // Sent by tabs to wait for setup to finish. It doesn't start anything that
  // isn't already running.
  const setup = await new Promise((resolve) => {
    deliver({ type: 'ready', port: { postMessage: ({ type }) => resolve(type), close () {} } })
  })
  await new Promise((resolve) => setTimeout(resolve, 200))
  await sbp('okTurtles.eventQueue/queueEvent', SETTING_CHELONIA_STATE, () => {})
  return { setup, shown, stateWrites }
}

// The user's language, and a server that answers only with the strings files,
// after `delay` ms. The first `failures` requests for them fail, like offline.
const serveStrings = (language, delay, failures = 0) => {
  Object.defineProperty(navigator, 'language', { value: language, configurable: true })
  const unreachableFetch = globalThis.fetch
  globalThis.fetch = (url, ...args) => {
    const file = /\/assets\/strings\/(\w+\.json)$/.exec(url)?.[1]
    if (!file) return unreachableFetch(url, ...args)
    if (failures-- > 0) return Promise.reject(new TypeError('Failed to fetch'))
    return new Promise((resolve) => {
      setTimeout(() => resolve(new Response(fs.readFileSync(path.join(ROOT, 'strings', file)))), delay)
    })
  }
}

const waitFor = async (what, condition, timeout = 15e3) => {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// A SW lifetime (like `lifetime`, without a session) that observes the pubsub
// client while the server is unreachable, with `pages` pages open. Every
// connection attempt fails right away (`nth` of the next one is then 2 or
// more: it never opened), and the next one is scheduled at least 1 s later.
// The SW starts setting up as soon as its script runs, and no message is sent
// until the first client is paused (no page) or waiting out its back-off (a
// page). Then a page opens (a `ready` message), which must replace the client
// with a new one.
const reconnection = async ({ messageListeners, pages }) => {
  const sbp = loadSbp()
  const { PUBSUB_RECONNECTION_SCHEDULED } = require('@chelonia/lib/pubsub')
  const { PUBSUB_INSTANCE } = require(path.join(ROOT, 'frontend/controller/instance-keys.js'))
  const { CONNECTION_RESTART_SELECTOR } = require(path.join(ROOT, 'frontend/utils/constants.ts'))
  const deliver = (data) => {
    messageListeners.forEach((fn) => fn({ data, source: { id: 'tab', postMessage () {} } }))
  }
  const current = () => sbp('okTurtles.data/get', PUBSUB_INSTANCE)
  // Pubsub clients, numbered in the order seen
  const ids = new Map()
  const idOf = (client) => {
    if (!ids.has(client)) ids.set(client, ids.size + 1)
    return ids.get(client)
  }
  const scheduled = []
  sbp('okTurtles.events/on', PUBSUB_RECONNECTION_SCHEDULED, (client, { nth }) => {
    scheduled.push({ client: idOf(client), nth })
  })
  const scheduledFor = (client) => scheduled.filter((e) => e.client === idOf(client)).map((e) => e.nth)
  const describeClient = (client) => ({
    id: idOf(client),
    state: client.state,
    // `destroy()` was called: it won't connect again
    destroyed: client.shouldReconnect === false,
    attemptScheduled: client.nextConnectionAttemptDelayID !== undefined,
    options: {
      maxRetries: client.options.maxRetries,
      maxReconnectionDelay: client.options.maxReconnectionDelay,
      reconnectOnTimeout: client.options.reconnectOnTimeout
    }
  })
  // A page opening: it sends `ready` and waits for the answer
  const openPage = () => new Promise((resolve) => {
    deliver({
      type: 'ready',
      port: { postMessage: ({ type }) => resolve({ type, clientWhenAnswered: current() }), close () {} }
    })
  })
  // Paused (destroyed) while no page is open; waiting out a back-off while a
  // page is open
  const settledState = pages === 0 ? 'closed' : 'reconnecting'

  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  await waitFor(`the pubsub client to be ${settledState}`, () => current()?.state === settledState, 60e3)
  const before = current()
  const settled = { ...describeClient(before), scheduled: scheduledFor(before) }
  const connectionOptions = { ...sbp('chelonia/config').connectionOptions }

  const answer = await openPage()
  const setup = answer.type
  const answeredBeforeRestart = answer.clientWhenAnswered === before
  await waitFor('the pubsub client to be replaced after a page opened', () => current() !== before)
  const after = current()
  // It connects right away: its first attempt fails too
  await waitFor('the new pubsub client to try to connect', () => scheduledFor(after).length > 0)
  const restarted = {
    ...describeClient(after),
    scheduled: scheduledFor(after),
    previous: describeClient(before),
    answeredBeforeRestart
  }

  // The tabs' restart request ("Retry now", a tab shown), made twice in a row
  // once the new client is paused too
  let restartSelector
  if (pages === 0) {
    await waitFor('the new pubsub client to be paused', () => current() === after && after.state === 'closed')
    const first = sbp(CONNECTION_RESTART_SELECTOR, 'retry-button')
    const afterFirst = current()
    const second = sbp(CONNECTION_RESTART_SELECTOR, 'retry-button')
    restartSelector = {
      results: [first, second],
      replacedByFirst: afterFirst !== after,
      stateAfterFirst: afterFirst.state,
      replacedBySecond: current() !== afterFirst
    }
  }

  return { setup, connectionOptions, settled, restarted, restartSelector }
}

// A SW lifetime woken up by the first of `messages`, which are sent by the
// server one after the other, each `via` 'push' or 'pubsub'. The ones over
// pubsub are emitted like the pubsub client does, since the server is
// unreachable.
const serverMessages = async ({ messageListeners, pushListeners, shown, messages, language, stringsDelay, stringsFailures, brokenIndexedDB }) => {
  const sbp = loadSbp()
  const { PUBSUB_RECONNECTION_SUCCEEDED, PUBSUB_SERVER_MESSAGE } = require('@chelonia/lib/pubsub')
  const { PUBSUB_INSTANCE } = require(path.join(ROOT, 'frontend/controller/instance-keys.js'))
  if (brokenIndexedDB) self.indexedDB.open = () => { throw new Error('IndexedDB is broken') }
  serveStrings(language, stringsDelay, stringsFailures)

  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  const steps = []
  for (const { via, data, reconnect } of messages) {
    const before = shown.length
    if (via === 'push') {
      // Until this settles, the browser keeps the SW running
      const extended = []
      pushListeners.forEach((fn) => fn({
        data: { json: () => ({ type: 'server_message', data }) },
        waitUntil: (promise) => extended.push(promise)
      }))
      await Promise.all(extended)
    } else {
      const client = () => sbp('okTurtles.data/get', PUBSUB_INSTANCE)
      await waitFor('the pubsub client', client)
      if (reconnect) {
        // What the pubsub client emits when its socket opens
        sbp('okTurtles.events/emit', PUBSUB_RECONNECTION_SUCCEEDED, client())
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      sbp('okTurtles.events/emit', PUBSUB_SERVER_MESSAGE, client(), data)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    steps.push(shown.slice(before))
  }
  await new Promise((resolve) => setTimeout(resolve, 200))
  return {
    steps,
    items: sbp('chelonia/rootState').notifications.items.filter((item) => item.type === 'SERVER_MESSAGE')
  }
}

// Whether the translations had loaded when the session was restored, and when
// the SW connected
const translationsOrder = async () => {
  const sbp = loadSbp()
  const { PUBSUB_INSTANCE } = require(path.join(ROOT, 'frontend/controller/instance-keys.js'))
  const { L } = require(path.join(ROOT, 'frontend/common/common.js'))
  const loaded = () => L('Warning') === 'Avertissement'
  serveStrings('fr-FR', 2000)
  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  await waitFor('the session', () => sbp('chelonia/rootState').loggedIn)
  const whenRestored = loaded()
  await waitFor('the pubsub client', () => sbp('okTurtles.data/get', PUBSUB_INSTANCE))
  return { whenRestored, whenConnected: loaded() }
}

// Which contracts this SW subscribes to with an authorization, i.e., who it
// tells the server the user is
const authorizedSubs = async () => {
  const sbp = loadSbp()
  const { PUBSUB_INSTANCE } = require(path.join(ROOT, 'frontend/controller/instance-keys.js'))
  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  const current = () => sbp('okTurtles.data/get', PUBSUB_INSTANCE)
  await waitFor('the pubsub client', () => current())
  return [ALICE, BOB, GROUP].filter((contractID) => {
    try {
      return !!current().options.subAuthorization(contractID)
    } catch (e) {
      // The seeded session has no keys, so signing the authorization fails
      if (!e.message.startsWith('Missing #sak')) throw e
      return true
    }
  })
}

// The selectors that matter here, in the order a login calls them. The server is
// unreachable, so retaining the identity contract is skipped, and the login
// fails once it needs that contract's state.
const loginCalls = async () => {
  const sbp = loadSbp()
  const { PUBSUB_INSTANCE } = require(path.join(ROOT, 'frontend/controller/instance-keys.js'))
  const { Secret } = require('@chelonia/lib/Secret')
  require(path.join(ROOT, 'frontend/controller/serviceworkers/sw-primary.ts'))
  await waitFor('the pubsub client', () => sbp('okTurtles.data/get', PUBSUB_INSTANCE))
  const calls = []
  for (const selector of ['chelonia/contract/retain', 'chelonia/pubsub/setIdentity', 'gi.actions/identity/_private/logout']) {
    sbp('sbp/filters/selector/add', selector, (domain, selector, [contractID]) => {
      calls.push([selector, contractID])
      // `false` skips the call
      return selector !== 'chelonia/contract/retain'
    })
  }
  await sbp('gi.actions/identity/login', { identityContractID: ALICE, transientSecretKeys: new Secret([]) }).catch(() => {})
  return calls
}

const runJob = ({ job, idbDir, wake, seedOptions, pages, ...options }) => {
  const messageListeners = []
  const pushListeners = []
  const shown = []
  const stateWrites = []
  setUpServiceWorkerScope({
    idbDir,
    messageListeners,
    pushListeners,
    pages,
    onNotification: (notification) => shown.push(notification),
    onPut: (key, value) => {
      if (!key.endsWith('CHELONIA_STATE')) return
      stateWrites.push({ loggedIn: value?.loggedIn, contractIDs: Object.keys(value?.contracts || {}).sort() })
    }
  })
  registerFrontendModules()
  if (job === 'seed') return seed(seedOptions)
  if (job === 'read') return readSavedState()
  if (job === 'age') return ageServerMessages(options.days)
  if (job === 'reconnection') return reconnection({ messageListeners, pages })
  if (job === 'serverMessages') return serverMessages({ messageListeners, pushListeners, shown, ...options })
  if (job === 'translationsOrder') return translationsOrder()
  if (job === 'authorizedSubs') return authorizedSubs()
  if (job === 'loginCalls') return loginCalls()
  return lifetime({ wake, messageListeners, shown, stateWrites, ...options })
}

// ---------------------------------------------------------------------------
// Main thread (test)
// ---------------------------------------------------------------------------

const runInWorker = (data) => new Promise((resolve, reject) => {
  const worker = new Worker(__filename, { workerData: data })
  let reply
  worker.once('message', (message) => {
    reply = message
    // Stop the SW, as the browser does
    worker.terminate()
  })
  worker.once('error', reject)
  worker.once('exit', (code) => {
    if (!reply) reject(new Error(`Worker for ${data.job} exited with code ${code} without a result`))
    else if (reply.error) reject(new Error(`Worker for ${data.job} failed: ${reply.error}`))
    else resolve(reply.result)
  })
})

if (!isMainThread) {
  Promise.resolve().then(() => runJob(workerData)).then(
    (result) => parentPort.postMessage({ result }),
    (e) => parentPort.postMessage({ error: e?.stack || String(e) })
  )
} else {
  describe('setupChelonia: Chelonia state across service worker restarts', function () {
    this.timeout(120e3)

    let idbDir
    const seedSession = (seedOptions) => runInWorker({ job: 'seed', idbDir, seedOptions })
    const loadSavedState = () => runInWorker({ job: 'read', idbDir })
    const startServiceWorker = async (wake, options) => {
      const result = await runInWorker({ job: 'lifetime', idbDir, wake, ...options })
      assert.equal(result.setup, 'ready', 'the SW finished setting up')
      return result
    }
    const isNearDistributionEnd = (n) => /Less than 1 week left/.test(n.body)

    beforeEach(function () {
      idbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-sw-restarts-'))
    })

    afterEach(function () {
      fs.rmSync(idbDir, { recursive: true, force: true })
    })

    it('saves notifications emitted while the SW starts up, so that restarting it does not show them again (#3158)', async function () {
      await seedSession()
      const first = await startServiceWorker('ping')
      assert.equal(first.shown.filter(isNearDistributionEnd).length, 1, 'the due notification is shown')

      const saved = await loadSavedState()
      assert.ok(saved.notifications.items.some((n) => n.type === 'NEAR_DISTRIBUTION_END'), 'the notification was saved before the SW was stopped')

      const second = await startServiceWorker('ping')
      assert.deepEqual(second.shown, [], 'restarting the SW shows no notification again')
    })

    it("shows the notifications due when the SW starts in the user's language (#2897)", async function () {
      await seedSession()
      const { shown } = await startServiceWorker('ping', { language: 'fr-FR', stringsDelay: 1000 })
      assert.equal(shown.filter(isNearDistributionEnd).length, 0, 'none in English')
      assert.equal(shown.filter((n) => n.body.startsWith("Il reste moins d'une semaine")).length, 1)
    })

    it('never overwrites the saved state before restoring it, even if a tab event wakes up the SW', async function () {
      await seedSession({ daysIntoPeriod: 10 })
      const before = await loadSavedState()
      const { shown, stateWrites } = await startServiceWorker('scroll')
      assert.deepEqual(shown, [], 'no notification is due, so only the tab event can save the state')
      assert.ok(stateWrites.length > 0, 'the tab event caused the SW to save the Chelonia state')
      const session = { loggedIn: before.loggedIn, contractIDs: Object.keys(before.contracts).sort() }
      stateWrites.forEach((written, i) => {
        assert.deepEqual(written, session, `state save #${i + 1} contains the restored session`)
      })

      const after = await loadSavedState()
      for (const key of Object.keys(before)) {
        if (key === 'notifications') {
          const hashes = new Set(after.notifications.items.map((n) => n.hash))
          assert.ok(before.notifications.items.every((n) => hashes.has(n.hash)), 'saved notifications are kept')
        } else {
          assert.deepEqual(after[key], before[key], `saved '${key}' is kept`)
        }
      }
    })
  })

  describe('setupChelonia: messages from the server itself', function () {
    this.timeout(120e3)

    const CREDITS = { code: 1000 }
    const CREDITS_TEXT = 'You are running out of credits and if you do not refill soon, your data is at risk of deletion.'
    let idbDir
    const receive = (messages, { language = 'en-US', ...options } = {}) =>
      runInWorker({ job: 'serverMessages', idbDir, messages, language, ...options })
    const loadSavedItems = async () => {
      const saved = await runInWorker({ job: 'read', idbDir })
      return saved.notifications.items.filter((item) => item.type === 'SERVER_MESSAGE')
    }

    beforeEach(async function () {
      idbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-sw-server-messages-'))
      // No other notification is due
      await runInWorker({ job: 'seed', idbDir, seedOptions: { daysIntoPeriod: 10 } })
    })

    afterEach(function () {
      fs.rmSync(idbDir, { recursive: true, force: true })
    })

    for (const via of ['push', 'pubsub']) {
      it(`shows the credit warning in the app and natively when it comes over ${via}`, async function () {
        const { steps: [shown], items } = await receive([{ via, data: CREDITS }])
        assert.ok(shown.length > 0, 'shown natively')
        for (const { title, body, tag } of shown) {
          assert.deepEqual({ title, body, tag }, { title: 'Warning', body: CREDITS_TEXT, tag: items[0].hash })
        }
        assert.equal(items.length, 1)
        assert.equal(items[0].body, CREDITS_TEXT)
        assert.equal(items[0].level, 'danger')
      })
    }

    it('adds a message that comes both ways only once, and shows it natively for every push', async function () {
      const { steps, items } = await receive([
        { via: 'pubsub', data: CREDITS }, { via: 'push', data: CREDITS }, { via: 'pubsub', data: CREDITS }
      ])
      assert.equal(items.length, 1)
      assert.deepEqual(steps.map((shown) => shown.length), [1, 1, 0])
      // The same tag, so the second one replaces the first
      assert.deepEqual(steps.flat().map(({ tag }) => tag), [items[0].hash, items[0].hash])
    })

    it('keeps it across a restart of the SW, and does not add it again when it comes after that', async function () {
      await receive([{ via: 'push', data: CREDITS }])
      const before = await loadSavedItems()
      assert.equal(before.length, 1, 'saved before the SW was stopped')
      const { steps, items } = await receive([{ via: 'pubsub', data: CREDITS }])
      assert.deepEqual(steps, [[]])
      assert.deepEqual(items, before)
    })

    it('does not add it again when the second one comes after midnight', async function () {
      await receive([{ via: 'push', data: CREDITS }])
      await runInWorker({ job: 'age', idbDir, days: 0.5 })
      const { steps, items } = await receive([{ via: 'pubsub', data: CREDITS }])
      assert.deepEqual(steps, [[]])
      assert.equal(items.length, 1)
    })

    it('shows the next credit warning, days later', async function () {
      const { items: [first] } = await receive([{ via: 'pubsub', data: CREDITS }])
      await runInWorker({ job: 'age', idbDir, days: 3 })
      const { steps: [shown], items } = await receive([{ via: 'pubsub', data: CREDITS }])
      assert.equal(shown.length, 1)
      assert.equal(items.length, 2)
      assert.equal(new Set(items.map(({ hash }) => hash)).size, 2)
      assert.ok(items.some(({ hash }) => hash === first.hash))
    })

    it('shows it again when the pubsub one comes days after the push, like the next warning', async function () {
      await receive([{ via: 'push', data: CREDITS }])
      await runInWorker({ job: 'age', idbDir, days: 3 })
      const { steps: [shown], items } = await receive([{ via: 'pubsub', data: CREDITS }])
      assert.equal(shown.length, 1)
      assert.equal(items.length, 2)
    })

    it('does not take a message for one that has only part of it', async function () {
      const both = { ...CREDITS, text: 'Hello' }
      const { items } = await receive([{ via: 'pubsub', data: CREDITS }, { via: 'pubsub', data: both }, { via: 'pubsub', data: both }])
      assert.deepEqual(items.map(({ body }) => body).sort(), ['Hello', CREDITS_TEXT])
    })

    it("shows the admin's text as it is, never as HTML", async function () {
      const text = 'Down <b>today</b> & tomorrow\n  - <img src=x onerror=alert(1)>'
      const { steps: [[shown]], items: [item] } = await receive([{ via: 'pubsub', data: { text } }])
      assert.deepEqual({ title: shown.title, body: shown.body }, { title: 'Message from the server', body: text })
      assert.equal(item.body, 'Down &lt;b&gt;today&lt;/b&gt; &amp; tomorrow\n  - &lt;img src=x onerror=alert(1)&gt;')
    })

    it('shows two codes this version does not know as two messages', async function () {
      const { items } = await receive([{ via: 'pubsub', data: { code: 1998 } }, { via: 'pubsub', data: { code: 1999 } }])
      assert.deepEqual(items.map(({ body }) => body), Array(2).fill('You have a new message from the server.'))
    })

    it("uses the user's language, even when a push has just woken up the SW", async function () {
      const { steps: [shown], items: [item] } = await receive([{ via: 'push', data: CREDITS }], { language: 'fr-FR', stringsDelay: 1000 })
      assert.equal(item.title, 'Avertissement')
      assert.ok(shown.length > 0 && shown.every(({ title }) => title === 'Avertissement'))
    })

    it('shows it in English if the translations take too long', async function () {
      const { steps: [shown], items: [item] } = await receive([{ via: 'push', data: CREDITS }], { language: 'fr-FR', stringsDelay: 60e3 })
      assert.equal(item.title, 'Warning')
      assert.ok(shown.length > 0 && shown.every(({ title }) => title === 'Warning'))
    })

    it('loads the translations when it connects again, if they could not load before', async function () {
      const { items } = await receive([
        { via: 'pubsub', data: { text: 'Hello' } }, { via: 'pubsub', data: CREDITS, reconnect: true }
      ], { language: 'fr-FR', stringsFailures: 1 })
      assert.equal(items.find(({ data }) => data.message.text).title, 'Message from the server')
      assert.equal(items.find(({ data }) => data.message.code).title, 'Avertissement')
    })

    it('waits for the translations to connect, but not to restore the session', async function () {
      assert.deepEqual(await runInWorker({ job: 'translationsOrder', idbDir }), { whenRestored: false, whenConnected: true })
    })

    it('shows nothing once the user has logged out', async function () {
      fs.rmSync(idbDir, { recursive: true, force: true })
      fs.mkdirSync(idbDir)
      const { steps, items } = await receive([{ via: 'push', data: CREDITS }, { via: 'pubsub', data: CREDITS }])
      assert.deepEqual(steps, [[], []])
      assert.deepEqual(items, [])
    })

    it('still shows a push natively when the SW cannot load its saved state', async function () {
      const { steps: [shown] } = await receive([{ via: 'push', data: CREDITS }], { brokenIndexedDB: true })
      assert.deepEqual(shown.map(({ title, body }) => ({ title, body })), [{ title: 'Warning', body: CREDITS_TEXT }])
    })

    it('ignores a malformed push', async function () {
      const { steps, items } = await receive([{ via: 'push', data: { code: '1000' } }, { via: 'push', data: null }])
      assert.deepEqual(steps, [[], []])
      assert.deepEqual(items, [])
    })

    it('tells the server who the user is when a session is restored, and only for their own identity', async function () {
      assert.deepEqual(await runInWorker({ job: 'authorizedSubs', idbDir }), [ALICE])
    })

    it('tells the server who the user is at login, once their identity contract is synced', async function () {
      fs.rmSync(idbDir, { recursive: true, force: true })
      fs.mkdirSync(idbDir)
      assert.deepEqual(await runInWorker({ job: 'loginCalls', idbDir }), [
        ['chelonia/contract/retain', ALICE],
        ['chelonia/pubsub/setIdentity', ALICE],
        ['gi.actions/identity/_private/logout', undefined]
      ])
    })
  })

  describe('setupChelonia: pubsub reconnection rules in the service worker', function () {
    this.timeout(120e3)

    const MAX_RECONNECTION_DELAY = 10 * 60 * 1000
    const expectedOptions = { maxRetries: Infinity, maxReconnectionDelay: MAX_RECONNECTION_DELAY, reconnectOnTimeout: true }
    const idbDirs = []
    const runReconnection = async (pages) => {
      const idbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-sw-reconnection-'))
      idbDirs.push(idbDir)
      const result = await runInWorker({ job: 'reconnection', idbDir, pages })
      assert.equal(result.setup, 'ready', 'the SW finished setting up')
      return result
    }

    after(function () {
      idbDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }))
    })

    describe('with no page open', function () {
      let result
      before(async function () {
        result = await runReconnection(0)
      })

      it('configures every pubsub client to retry forever, backed off up to 10 minutes', function () {
        const { maxRetries, maxReconnectionDelay, reconnectOnTimeout } = result.connectionOptions
        assert.deepEqual({ maxRetries, maxReconnectionDelay, reconnectOnTimeout }, expectedOptions, 'chelonia/config connectionOptions (reconnectOnTimeout kept from the defaults)')
        assert.deepEqual(result.settled.options, expectedOptions, 'the first client got them')
        assert.deepEqual(result.restarted.options, expectedOptions, 'a re-created client gets them too')
      })

      it('pauses (destroys) the client after a failed attempt', function () {
        const { settled } = result
        assert.equal(settled.id, 1, 'the client created by the setup, which nothing replaced')
        assert.ok(settled.scheduled.some((nth) => nth >= 2), `an attempt that never opened failed and the next one was scheduled (nth: ${JSON.stringify(settled.scheduled)})`)
        assert.equal(settled.state, 'closed')
        assert.equal(settled.destroyed, true, 'the current client was destroyed')
        assert.equal(settled.attemptScheduled, false, 'no attempt is left scheduled')
      })

      it('re-creates a paused client when a page opens, after answering it', function () {
        const { settled, restarted } = result
        assert.equal(restarted.answeredBeforeRestart, true, 'the page got its answer before the client was replaced')
        assert.notEqual(restarted.id, settled.id, 'a new client')
        assert.ok(restarted.scheduled.length > 0, 'which tried to connect right away')
      })

      it('registers sw/connection/restart, which re-creates a paused client once', function () {
        const { results, replacedByFirst, stateAfterFirst, replacedBySecond } = result.restartSelector
        assert.deepEqual(results, ['reconnecting', 'nothing-to-do'])
        assert.equal(replacedByFirst, true, 'the first call replaced the paused client')
        assert.equal(stateAfterFirst, 'connecting', 'with one that connects right away')
        assert.equal(replacedBySecond, false, 'the second call, made while connecting, left it alone')
      })
    })

    describe('with a page open', function () {
      let result
      before(async function () {
        result = await runReconnection(1)
      })

      it('keeps retrying after a failed attempt', function () {
        const { settled } = result
        assert.equal(settled.id, 1, 'the client created by the setup, which nothing replaced')
        assert.ok(settled.scheduled.some((nth) => nth >= 2), `an attempt that never opened failed and the next one was scheduled (nth: ${JSON.stringify(settled.scheduled)})`)
        assert.equal(settled.state, 'reconnecting')
        assert.equal(settled.destroyed, false, 'the client was not paused')
        assert.equal(settled.attemptScheduled, true)
      })

      it('re-creates a client waiting out its back-off when a page opens, after answering it', function () {
        const { settled, restarted } = result
        assert.equal(restarted.answeredBeforeRestart, true, 'the page got its answer before the client was replaced')
        assert.notEqual(restarted.id, settled.id, 'a new client')
        assert.equal(restarted.previous.destroyed, true, 'the old client was destroyed')
        assert.equal(restarted.previous.attemptScheduled, false, 'and its scheduled attempt cancelled')
        assert.ok(restarted.scheduled.length > 0, 'the new client tried to connect right away')
      })
    })
  })
}
