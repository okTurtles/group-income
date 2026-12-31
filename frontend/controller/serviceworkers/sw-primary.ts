'use strict'

import { deserializer, serializer } from '@chelonia/serdes'
import { MESSAGE_RECEIVE, MESSAGE_SEND, PROPOSAL_ARCHIVED, GLOBAL_NOTIFICATION_SETTINGS_KEY } from '@model/contracts/shared/constants.js'
import periodicNotificationEntries from '@model/notifications/mainPeriodicNotificationEntries.ts'
import { makeNotification } from '@model/notifications/nativeNotification.ts'
import '@model/notifications/periodicNotifications.ts'
import '@model/swCaptureLogs.ts'
import '@sbp/okturtles.data'
import '@sbp/okturtles.eventqueue'
import '@sbp/okturtles.events'
import sbp from '@sbp/sbp'
import '~/frontend/controller/actions/index.ts'
import { registerKvSlots } from '~/frontend/controller/actions/kv-slots.ts'
import chatroomGetters from '~/frontend/model/chatroom/getters.ts'
import getters from '~/frontend/model/getters.ts'
import { MAX_JOURNAL_EXPORT_BYTES, orderJournalCandidates, selectJournalsWithinBudget } from '~/frontend/model/journal/exportSize.ts'
import { sanitizeJournal } from '~/frontend/model/journal/sanitize.ts'
import notificationGetters from '~/frontend/model/notifications/getters.ts'
import '~/frontend/model/notifications/selectors.ts'
import setupChelonia, { connectionMonitor, reconnectionPolicy } from '~/frontend/setupChelonia.ts'
import { SPMessage } from '@chelonia/lib/SPMessage'
import { Secret } from '@chelonia/lib/Secret'
import { CHELONIA_KV_UPDATED, CHELONIA_KV_STATUS_CHANGED, CHELONIA_RESET, CONTRACTS_MODIFIED, CONTRACT_IS_SYNCING, CONTRACT_REGISTERED, EVENT_HANDLED } from '@chelonia/lib/events'
import '@chelonia/lib/persistent-actions'
import { NOTIFICATION_TYPE } from '@chelonia/lib/pubsub'
import {
  CHELONIA_STATE_MODIFIED, LOGGING_OUT, LOGIN, LOGIN_ERROR, LOGOUT,
  ACCEPTED_GROUP, CAPTURED_LOGS, CHATROOM_USER_STOP_TYPING,
  CHATROOM_USER_TYPING, CONNECTION_STATUS_CHANGED, DELETED_CHATROOM,
  ERROR_GROUP_GENERAL_CHATROOM_DOES_NOT_EXIST, ERROR_JOINING_CHATROOM,
  JOINED_CHATROOM, JOINED_GROUP,
  LEFT_CHATROOM, LEFT_GROUP, NAMESPACE_REGISTRATION,
  NEW_CHATROOM_NOTIFICATION_SETTINGS,
  NEW_CHATROOM_SCROLL_POSITION,
  NOTIFICATION_EMITTED, NOTIFICATION_REMOVED,
  OFFLINE, ONLINE, RECONNECTING,
  RECONNECTION_FAILED, SERIOUS_ERROR, SWITCH_GROUP
} from '~/frontend/utils/events.js'
import { CONNECTION_RESTART_SELECTOR, CONNECTION_STATUS_SELECTOR } from '~/frontend/utils/constants.ts'
import './push.ts'
import './sw-namespace.ts'

// This module runs only in the service worker, where `self` is a
// `ServiceWorkerGlobalScope`. But TypeScript's lib.dom assumes it is a `Window`,
// so we declare it as `any` to satisfy the type checker.
declare const self: any

console.info('APP_VERSION:', process.env.APP_VERSION)
console.info('GI_GIT_VERSION:', process.env.GI_GIT_VERSION)
console.info('CONTRACTS_VERSION:', JSON.stringify(process.env.CONTRACTS_VERSION))
console.info('LIGHTWEIGHT_CLIENT:', process.env.LIGHTWEIGHT_CLIENT)
console.info('NODE_ENV:', process.env.NODE_ENV)

if (process.env.CI) {
  const originalFetch = self.fetch
  self.fetch = (...args) => {
    return originalFetch.apply(self, args).catch(e => {
      console.error('FETCH FAILED', args, new Error().stack, e)
      throw e
    })
  }
}

deserializer.register(SPMessage)
deserializer.register(Secret)

// https://serviceworke.rs/message-relay_service-worker_doc.html
// https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers
// https://jakearchibald.com/2014/using-serviceworker-today/
// https://github.com/w3c/ServiceWorker/blob/master/explainer.md
// https://frontendian.co/service-workers
// https://stackoverflow.com/a/49748437 => https://medium.com/@nekrtemplar/self-destroying-serviceworker-73d62921d717 => https://love2dev.com/blog/how-to-uninstall-a-service-worker/

const reducer = (o, v) => { o[v] = true; return o }
// Status queries, made periodically: `chelonia/pubsub/status` by the
// connection monitor every few seconds, and `sw/connection/status` by each
// visible tab every 30 s and on connection events. Also
// `sw/connection/restart`, which each tab calls whenever it becomes visible.
// They aren't logged at the debug level, here or in the `message` handler.
const statusSelectors = ['chelonia/pubsub/status', CONNECTION_STATUS_SELECTOR, CONNECTION_RESTART_SELECTOR]
// Domains for which debug logging won't be enabled.
const domainBlacklist = [
  'sbp',
  'okTurtles.data'
].reduce(reducer, {})
// Selectors for which debug logging won't be enabled.
const selectorBlacklist = [
  'chelonia.db/get',
  'chelonia.db/set',
  'chelonia/rootState',
  'chelonia/haveSecretKey',
  'chelonia/private/enqueuePostSyncOps',
  'chelonia/private/invoke',
  ...statusSelectors,
  'state/vuex/state',
  'state/vuex/getters',
  'state/vuex/settings',
  'gi.db/settings/save',
  'gi.db/logs/save'
].reduce(reducer, {})
sbp('sbp/filters/global/add', (domain, selector, data) => {
  if (domainBlacklist[domain] || selectorBlacklist[selector]) return
  console.debug(`[sbp] ${selector}`, data)
})

// This function sets up state keys used in the SW that mirror the corresponding
// Vuex keys
const setupRootState = () => {
  const rootState = sbp('chelonia/rootState')

  if (!rootState.chatroom) rootState.chatroom = Object.create(null)
  if (!rootState.chatroom.chatNotificationSettings) rootState.chatroom.chatNotificationSettings = Object.create(null)
  if (!rootState.chatroom.chatRoomScrollPosition) rootState.chatroom.chatRoomScrollPosition = Object.create(null)

  if (!rootState.notifications) rootState.notifications = Object.create(null)
  if (!rootState.notifications.items) rootState.notifications.items = []

  if (!rootState.periodicNotificationAlreadyFiredMap) {
    rootState.periodicNotificationAlreadyFiredMap = {
      alreadyFired: Object.create(null), // { notificationKey: boolean },
      lastRun: Object.create(null) // { notificationKey: number },
    }
  }

  if (!rootState.namespaceLookups) rootState.namespaceLookups = Object.create(null)
  if (!rootState.reverseNamespaceLookups) rootState.reverseNamespaceLookups = Object.create(null)

  if (!rootState.deviceSettings) rootState.deviceSettings = Object.create(null)
}

sbp('okTurtles.events/on', CHELONIA_RESET, setupRootState)

const broadcastMessage = (...args) => {
  self.clients.matchAll()
    .then((clientList) => {
      // eslint-disable-next-line require-await
      return Promise.all(clientList.map(async (client) => {
        return client.postMessage(...args)
      })).catch(e => {
        console.error('[broadcastMessage] Error', args, e)
      })
    })
}

// These are all of the events that will be forwarded to all open tabs and windows
;[
  CHELONIA_RESET, CONTRACTS_MODIFIED, CONTRACT_IS_SYNCING,
  ERROR_GROUP_GENERAL_CHATROOM_DOES_NOT_EXIST, ERROR_JOINING_CHATROOM,
  EVENT_HANDLED, LOGIN, LOGIN_ERROR, LOGOUT, LOGGING_OUT, ACCEPTED_GROUP,
  CHATROOM_USER_STOP_TYPING, CHATROOM_USER_TYPING, DELETED_CHATROOM,
  CHELONIA_KV_UPDATED, CHELONIA_KV_STATUS_CHANGED, CONNECTION_STATUS_CHANGED,
  LEFT_CHATROOM, LEFT_GROUP, JOINED_CHATROOM, JOINED_GROUP,
  NOTIFICATION_TYPE.VERSION_INFO,
  MESSAGE_RECEIVE, MESSAGE_SEND, NAMESPACE_REGISTRATION,
  NOTIFICATION_EMITTED,
  NOTIFICATION_REMOVED, OFFLINE, ONLINE,
  RECONNECTING, RECONNECTION_FAILED, PROPOSAL_ARCHIVED, SERIOUS_ERROR, SWITCH_GROUP
].forEach(et => {
  sbp('okTurtles.events/on', et, (...args) => {
    const { data, transferables } = serializer(args, true)
    const message = {
      type: 'event',
      subtype: et,
      data
    }
    broadcastMessage(message, transferables)
  })
})

sbp('okTurtles.events/on', CONTRACT_REGISTERED, (contract) => {
  // Remove function types from contract data
  // This avoids unnecessary MessagePorts
  const argsCopy = {
    manifest: contract.manifest,
    name: contract.name
  }
  const { data, transferables } = serializer([argsCopy], true)
  const message = {
    type: 'event',
    subtype: CONTRACT_REGISTERED,
    data
  }
  broadcastMessage(message, transferables)
})

// This event (`NEW_CHATROOM_SCROLL_POSITION`) requires special handling because
// it can be sent from the SW to clients or from clients to the SW. Handling it
// the normal way (in the forwarding logic above) would result in event loops.
sbp('okTurtles.events/on', NEW_CHATROOM_SCROLL_POSITION, (args) => {
  // Set a 'from' parameter to signal it comes from the SW
  const argsCopy = { ...args, from: 'sw' }
  const { data, transferables } = serializer([argsCopy], true)
  const message = {
    type: 'event',
    subtype: NEW_CHATROOM_SCROLL_POSITION,
    data
  }
  broadcastMessage(message, transferables)
})
sbp('okTurtles.events/on', NEW_CHATROOM_NOTIFICATION_SETTINGS, (args) => {
  // Set a 'from' parameter to signal it comes from the SW
  const argsCopy = { ...args, from: 'sw' }
  const { data, transferables } = serializer([argsCopy], true)
  const message = {
    type: 'event',
    subtype: NEW_CHATROOM_NOTIFICATION_SETTINGS,
    data
  }
  broadcastMessage(message, transferables)
})

// Logs are treated especially to avoid spamming logs with event emitted
// entries
sbp('okTurtles.events/on', CAPTURED_LOGS, (...args) => {
  const { data, transferables } = serializer(args, true)
  const message = {
    type: CAPTURED_LOGS,
    data
  }
  broadcastMessage(message, transferables)
})

sbp('sbp/selectors/register', {
  'state/vuex/state': () => sbp('chelonia/rootState'),
  'state/vuex/getters': (() => {
    // Singleton lazily generated getters
    let computedGetters

    return () => {
      if (!computedGetters) {
        computedGetters = Object.create(null)
        Object.defineProperties(computedGetters, Object.fromEntries(Object.entries(getters).map(([getter, fn]: [string, Fn]) => {
          return [getter, {
            get: function () {
              const state = sbp('chelonia/rootState')
              // `fn` takes the state as the first parameter and the getters as
              // a second parameter. We use `this` instead of `computedGetters`
              // so that we can locally override the `computedGetters` object
              // (e.g., using inheritance or a `Proxy`) to redefine certain
              // getters. This is convenient, but it's incompatible with the
              // way Vuex getters work, which do _not_ use `this`.
              // This incompatibility is fine, since one has to go out of their
              // way to make `this` and `computedGetters` different.
              return fn(state, this)
            }
          }]
        })))
        Object.defineProperties(computedGetters, Object.fromEntries(Object.entries(chatroomGetters).map(([getter, fn]: [string, Fn]) => {
          return [getter, {
            get: function () {
              const state = sbp('chelonia/rootState')
              // `state.chatroom` represents the `chatroom` module. For the SW,
              // this is defined in `sw-primary.ts`.
              // The same idea applies here for the use of `this` instead of
              // `computedGetters` as above.
              return fn(state.chatroom || {}, this, state)
            }
          }]
        })))
        Object.defineProperties(computedGetters, Object.fromEntries(Object.entries(notificationGetters).map(([getter, fn]: [string, Fn]) => {
          return [getter, {
            get: function () {
              const state = sbp('chelonia/rootState')
              // `state.chatroom` represents the `chatroom` module. For the SW,
              // this is defined in `sw-primary.ts`.
              // The same idea applies here for the use of `this` instead of
              // `computedGetters` as above.
              return fn(state.notifications || {}, this, state)
            }
          }]
        })))
        Object.defineProperty(computedGetters, 'currentPaymentPeriodForGroup', {
          get: function () {
            return (state) => this.periodStampGivenDateForGroup(state, new Date())
          }
        })
      }

      return computedGetters
    }
  })()
})

const ourLocation = new URL(self.location)

sbp('sbp/selectors/register', {
  'controller/router': () => {
    return { options: { base: ourLocation.searchParams.get('routerBase') } }
  }
})

sbp('sbp/selectors/register', {
  'appLogs/save': () => sbp('swLogs/save')
})

sbp('sbp/selectors/register', {
  'sw/version': () => {
    return {
      appVersion: process.env.APP_VERSION,
      GI_GIT_VERSION: process.env.GI_GIT_VERSION,
      contractsVersion: process.env.CONTRACTS_VERSION,
      LIGHTWEIGHT_CLIENT: process.env.LIGHTWEIGHT_CLIENT,
      NODE_ENV: process.env.NODE_ENV
    }
  },
  // The same status as the `CONNECTION_STATUS_CHANGED` event, for tabs that
  // have just opened (or missed events)
  [CONNECTION_STATUS_SELECTOR]: () => connectionMonitor.getStatus(),
  // Restarts the reconnection cycle if the connection is down (see
  // `reconnectionPolicy.ts`). Its answer (`RestartResult`) is informative.
  [CONNECTION_RESTART_SELECTOR]: (reason) => reconnectionPolicy.restart(reason),
  'sw/deviceSettings/set': (key, value) => {
    const reactiveSet = sbp('chelonia/config').reactiveSet
    const rootState = sbp('chelonia/rootState')
    reactiveSet(rootState.deviceSettings, key, value)
  },
  'sw/deviceSettings/get': (key) => {
    return sbp('chelonia/rootState').deviceSettings[key]
  },
  'sw/journal/getAll': () => {
    const rootState = sbp('chelonia/rootState')
    // Only metadata here: `selectJournalsWithinBudget` loads the journals one
    // at a time, in priority order, so a journal left out becomes garbage once
    // it has been measured. Every load happens within this synchronous call, so
    // all journals are read from the same state.
    const candidates = Object.keys(rootState.contracts || {}).map(contractID => ({
      contractID,
      // Contract IDs are opaque hashes, so the export labels each journal with
      // its contract type to tell groups, chatrooms and identities apart.
      type: rootState.contracts[contractID]?.type ?? '(unknown)',
      // `sanitizeJournal` mutates the clone returned by `chelonia/journal/get`.
      // It runs before the byte accounting, so that the budget measures what
      // is actually written to the file.
      loadJournal: () => {
        const journal = sbp('chelonia/journal/get', contractID)
        return journal ? sanitizeJournal(journal) : undefined
      }
    }))

    return selectJournalsWithinBudget(
      orderJournalCandidates(candidates, rootState.loggedIn?.identityContractID),
      MAX_JOURNAL_EXPORT_BYTES
    )
  }
})

sbp('gi.periodicNotifications/importNotifications', periodicNotificationEntries)

// Set up periodic notifications on the `CHELONIA_RESET` event. We do this here,
// before calling `setupRootState`, so that the `CHELONIA_RESET` it will trigger
// will set up periodic notifications.
sbp('okTurtles.events/on', CHELONIA_RESET, () => {
  sbp('gi.periodicNotifications/clearStatesAndStopTimers')
  sbp('gi.periodicNotifications/init')
})

let currentVersionInfo
sbp('okTurtles.events/on', NOTIFICATION_TYPE.VERSION_INFO, (versionInfo) => {
  currentVersionInfo = versionInfo
})

sbp('okTurtles.data/set', 'API_URL', self.location.origin)
setupRootState()
const setupPromise = setupChelonia().then(() => {
  // `chelonia/kv/*` selectors are now registered; safe to declare slots.
  registerKvSlots()
})

self.addEventListener('install', function (event) {
  console.debug('[sw] install')
  // `skipWaiting` tells the browser that the SW should immediately move from
  // installed to activated (or from waiting to activated). We only want to do
  // this after setup is complete, hence the `.then`.
  event.waitUntil(setupPromise.then(() => self.skipWaiting()))
})

self.addEventListener('activate', function (event) {
  console.debug('[sw] activate')

  // 'clients.claim()' reference: https://web.dev/articles/service-worker-lifecycle#clientsclaim
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', function (event) {
  console.debug(`[sw] fetch : ${event.request.method} - ${event.request.url}`)
})

// TODO: this doesn't persist data across browser restarts, so try to use
// the cache instead, or just localstorage. Investigate whether the service worker
// has the ability to access and clear the localstorage periodically.
/* const store = {}
const sendMessageToClient = async function (payload) {
  if (!store.clientId) {
    console.error('[sw] Cannot send a message to a client, because no client id is found')
    return
  }

  const client = await self.clients.get(store.clientId)
  if (client) {
    client.postMessage(payload)
  }
}
*/

// A tab's request for one of the `statusSelectors`. The selector is the first
// serialized argument, as a plain string.
const isStatusQuery = (data: any): boolean =>
  data?.type === 'sbp' && Array.isArray(data.data) && statusSelectors.includes(data.data[0])

self.addEventListener('message', function (event) {
  const quiet = isStatusQuery(event.data)
  if (!quiet) console.debug(`[sw] message from ${event.source.id} of type ${event.data?.type}.`)
  // const client = await self.clients.get(event.source.id)
  // const client = await self.clients.get(event.clientId)
  if (typeof event.data === 'object' && event.data.type) {
    if (!quiet) console.debug('[sw] event received:', event.data)
    switch (event.data.type) {
      case 'sbp': {
        // We don't filter the selectors because such a filter would be
        // difficult to implement and easy to circumvent.
        const port = event.data.port
        let revokables

        ;(async () => await sbp(...(deserializer(event.data.data) as [string, ...unknown[]])))().then((r) => {
          const { data, transferables, revokables: rr } = serializer(r)
          revokables = rr
          port.postMessage([true, data], transferables)
        }).catch((e) => {
          // Close old revokables before overwriting them to avoid leaking ports
          revokables?.forEach(r => r.close())
          try {
            const { data, transferables, revokables: rr } = serializer(e, true)
            // For consistency. Because of `true` as the second parameter, rr
            // should be empty
            revokables = rr
            port.postMessage([false, data], transferables)
          } catch (serialErr) {
            // Handle un-serializable/uncloneable exceptions to prevent the client's Promise from hanging
            revokables = null
            const { data, transferables } = serializer(
              new Error(e instanceof Error ? e.message : 'SW execution error'),
              true
            )
            port.postMessage([false, data], transferables)
          }
        }).finally(() => {
          // Note: `revokables` _not_ closed because doing so would prevent the
          // caller from using them.
          // // revokables?.forEach(r => r.close())
          port.close()
        })
        break
      }
      case 'ping':
        event.source.postMessage({ type: 'pong' })
        break
      case 'shutdown':
        self.registration.unregister()
          .then(function () {
            return self.clients.matchAll()
          })
          .then(function (clients) {
            // Force a refresh of each SW window. This ensures that the service
            // worker is completely removed
            clients.forEach(client => client.navigate(client.url))
          })
        break
      case 'skip-waiting':
        self.skipWaiting()
        break
      case 'event':
        sbp('okTurtles.events/emit', event.data.subtype, ...(deserializer(event.data.data) as unknown[]))
        break
      case 'ready': {
        // The 'ready' message is sent by a client (i.e., a tab or window) to
        // ensure that Chelonia has been setup
        const port = event.data.port
        const setup = setupChelonia()
        Promise.race([
          setup,
          new Promise((resolve, reject) => {
            setTimeout(() => {
              reject(new Error('Timed out setting up Chelonia'))
            }, 30e3)
          })
        ]).then(() => {
          port.postMessage({
            type: 'ready',
            currentSyncs: sbp('chelonia/contract/currentSyncs'),
            appVersion: process.env.APP_VERSION
          })
        }, (e) => {
          port.postMessage({ type: 'error', error: e })
        }).finally(() => {
          port.close()
        })
        // A page was opened or refreshed: if the connection is down, a new
        // reconnection cycle starts, with short delays, and an open one whose
        // subscriptions the server keeps refusing is replaced (see
        // `reconnectionPolicy.ts`). It's sent once per service worker by
        // each page, including pages from older app versions. In a timer, so
        // that the answer above goes first.
        setup.then(() => {
          setTimeout(() => reconnectionPolicy.restart('page-opened'), 0)
        }, () => {})

        // If the window is outdated (different appVersion), trigger an event
        // of type 'NOTIFICATION_TYPE.VERSION_INFO'.
        // This handles new SW clients that have an outdated
        // `process.env.APP_VERSION` (for example, by having loaded a cached
        // version of `main.js`).
        if (
          currentVersionInfo &&
          event.source &&
          event.data.appVersion !== currentVersionInfo.appVersion
        ) {
          event.source.postMessage({
            type: 'event',
            subtype: NOTIFICATION_TYPE.VERSION_INFO,
            data: [currentVersionInfo]
          })
        }
        break
      }
      default:
        console.error('[sw] unknown message type:', event.data)
        break
    }
  } else {
    console.error('[sw] unexpected data:', event.data)
  }
})

// Handle clicks on notifications issued via registration.showNotification().
self.addEventListener('notificationclick', event => {
  console.debug('[sw] Notification clicked:', event.notification)
  event.notification.close()

  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clientList) => {
      clientList.sort((a, b) => {
        if (a.focused !== b.focused) {
          return a.focused ? -1 : 1
        }
        if (a.visibilityState !== b.visibilityState) {
        // order is visible, prerender, hidden
          if (a.visibilityState === 'visible') return -1
          if (b.visibilityState === 'visible') return 1
          if (a.visibilityState === 'hidden') return 1
          if (b.visibilityState === 'hidden') return -1
        }

        return 0
      })
      // If there are no open windows, open a new window when the notification
      // is clicked
      if (!clientList.length) {
        return self.clients.openWindow(`${sbp('controller/router').options.base}${event.notification.data.path ?? '/'}`).then((client) => {
          if (event.notification.data?.sbpInvocation) {
            const { data } = serializer(event.notification.data.sbpInvocation, true)
            client.postMessage({
              type: 'sbp',
              data
            })
          } else if (event.notification.data?.groupID) {
            client.postMessage({
              type: 'sbp',
              data: ['state/vuex/commit', 'setCurrentGroupId', { contractID: event.notification.data.groupID }]
            })
          }

          return client
        })
      }
      // Otherwise, pick the first client
      const client = clientList[0]
      if (event.notification.data?.sbpInvocation) {
        const { data } = serializer(event.notification.data.sbpInvocation, true)
        client.postMessage({
          type: 'sbp',
          data
        })
      } else if (event.notification.data?.path) {
        client.postMessage({
          type: 'navigate',
          groupID: event.notification.data.groupID,
          path: event.notification.data.path
        })
      }
      if (!client.focused) return client.focus()
    }))
})

sbp('okTurtles.events/on', NEW_CHATROOM_SCROLL_POSITION, ({ chatRoomID, messageHash }) => {
  const rootState = sbp('chelonia/rootState')
  if (messageHash) {
    rootState.chatroom.chatRoomScrollPosition[chatRoomID] = messageHash
  } else {
    delete rootState.chatroom.chatRoomScrollPosition[chatRoomID]
  }
  sbp('okTurtles.events/emit', CHELONIA_STATE_MODIFIED)
})

sbp('okTurtles.events/on', NOTIFICATION_EMITTED, (notification, { silent = false } = {}) => {
  if (silent) return
  const rootState = sbp('state/vuex/state')
  const rootGetters = sbp('state/vuex/getters')
  const icon = notification.avatarUserID && rootGetters.ourContactProfilesById[notification.avatarUserID]?.picture
    ? rootGetters.ourContactProfilesById[notification.avatarUserID].picture
    : (notification.groupID && rootState[notification.groupID])
        ? rootGetters.groupSettingsForGroup(rootState[notification.groupID]).groupPicture
        : undefined

  makeNotification({
    icon: icon || undefined,
    title: notification.title,
    body: notification.plaintextBody,
    groupID: notification.groupID,
    path: notification.linkTo,
    sbpInvocation: notification.sbpInvocation
  }).catch(e => {
    console.error('Error displaying native notification', e)
  })
})

const cheloniaReactiveSet = (state, key, value) => {
  const { reactiveSet } = sbp('chelonia/config')
  reactiveSet(state, key, value)
}

sbp('okTurtles.events/on', NEW_CHATROOM_NOTIFICATION_SETTINGS, ({ chatRoomID, settings, isGlobal = false }) => {
  const rootState = sbp('chelonia/rootState')
  if (isGlobal) {
    chatRoomID = GLOBAL_NOTIFICATION_SETTINGS_KEY
  }

  if (chatRoomID) {
    // Why not `const currentSettings = rootState.chatroom.chatNotificationSettings[chatRoomID] || {}` below?:
    // 'reactiveSet' has a check for `o[k] !== v`, so if the chatroom has existing settings
    // then the updates won't get persisted due to the same obj reference. So assigning currentSettings variable like below.
    const currentSettings = {
      ...(rootState.chatroom.chatNotificationSettings[chatRoomID] || {})
    }

    for (const key in settings) {
      currentSettings[key] = settings[key]
    }

    cheloniaReactiveSet(rootState.chatroom.chatNotificationSettings, chatRoomID, currentSettings)
  }
})
