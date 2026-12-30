'use strict'

// import SBP stuff before anything else so that domains register themselves before called
import { L } from '@common/common.js'
import '@model/captureLogs.ts'
import '@sbp/okturtles.data'
import '@sbp/okturtles.eventqueue'
import '@sbp/okturtles.events'
import sbp from '@sbp/sbp'
import ALLOWED_URLS, { installAllowedUrls } from '@view-utils/allowedUrls.ts'
import 'wicg-inert'
import '@chelonia/lib/local-selectors'
// import '@chelonia/lib/persistent-actions' // Commented out as persistentActions are not being used
import './controller/app/index.js'
import './controller/backend.ts'
import { applyNamespaceUpdateToVuex } from './controller/namespace.ts'
import router from './controller/router.ts'
import './controller/service-worker.ts'
import store from './model/state.ts'
import { CONNECTION_RESTART_SELECTOR, CONNECTION_STATUS_SELECTOR } from './utils/constants.ts'
import { NAMESPACE_REGISTRATION, SERIOUS_ERROR } from './utils/events.js'
import App from './App.vue'
import './views/utils/avatar.js'
import { installI18n } from './views/utils/i18n.js'
import './views/utils/ui.ts'
import { installVError } from './views/utils/vError.ts'
import { installVFocus } from './views/utils/vFocus.js'
import { installVSafeHtml } from './views/utils/vSafeHtml.js'
import hasAllRequiredFeatures from '@model/featureCheck.ts'
import { configureCompat, createApp } from 'vue'
import './model/notifications/periodicNotifications.ts'
import { installVuePlugins } from './utils/init-vue-plugins.js'
import { installLazyComponents } from './utils/lazyLoadedView.ts'
import { registerVideojsTranslations } from '@view-utils/videojs.ts'

console.info('APP_VERSION:', process.env.APP_VERSION)
console.info('GI_GIT_VERSION:', process.env.GI_GIT_VERSION)
console.info('CONTRACTS_VERSION:', JSON.stringify(process.env.CONTRACTS_VERSION))
console.info('LIGHTWEIGHT_CLIENT:', process.env.LIGHTWEIGHT_CLIENT)
console.info('NODE_ENV:', process.env.NODE_ENV)

// this needs to be done early so that any code that depends on it
// (like translations stuff) doesn't break.
sbp('okTurtles.data/set', 'API_URL', self.location.origin)

if (process.env.CI) {
  const originalFetch = self.fetch
  self.fetch = (...args) => {
    return originalFetch.apply(self, args).catch(e => {
      console.error('FETCH FAILED', args, new Error().stack, e)
      throw e
    })
  }
}

async function startApp () {
  // NOTE: we setup this global SBP filter and domain regs here
  //       to get logging for all subsequent SBP calls.
  //       In the future we might move it elsewhere.
  // ?debug=true
  // force debug output even in production
  const debugParam = new URLSearchParams(window.location.search).get('debug')
  if (process.env.NODE_ENV !== 'production' || debugParam === 'true') {
    const reducer = (o, v) => { o[v] = true; return o }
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
      'state/vuex/state',
      'state/vuex/getters',
      'state/vuex/settings',
      'gi.db/settings/save',
      // Queried by the connection banner, periodically and on connection events
      CONNECTION_STATUS_SELECTOR,
      // Called whenever the tab becomes visible
      CONNECTION_RESTART_SELECTOR
    ].reduce(reducer, {})
    sbp('sbp/filters/global/add', (domain, selector, data) => {
      if (domainBlacklist[domain] || selectorBlacklist[selector]) return
      console.debug(`[sbp] ${selector}`, data)
    })
    // Re-enable debug logging for 'gi.db/settings/save', but won't log the saved data.
    sbp('sbp/filters/selector/add', 'gi.db/settings/save', (domain, selector, data) => {
      console.debug("[sbp] 'gi.db/settings/save'", data[0])
    })
  }

  // Set up event listeners to keep local (Vuex) and Chelonia states in sync
  // NOTE: `Reflect.set` and `Reflect.deleteProperty` are the Vue 3 equivalents of `Vue.set()` and `Vue.delete()`, which
  // were removed because Vue 3 tracks added and deleted keys by itself. Technically, plain `state.a = b` and
  // `delete state.a` are just as reactive, but we pass these explicitly, rather than relying on Chelonia's defaults,
  // to make sure that the UI always reacts to the changes Chelonia makes.
  // Reference: https://v3-migration.vuejs.org/breaking-changes/#removed-apis
  sbp('chelonia/externalStateSetup', {
    stateSelector: 'state/vuex/state',
    reactiveSet: Reflect.set,
    reactiveDel: Reflect.deleteProperty
  })

  // [SW] The following is be needed to keep namespace registrations in sync
  // between the SW and each tab. It is not needed if everything is running in
  // the same context
  sbp('okTurtles.events/on', NAMESPACE_REGISTRATION, (update) => {
    applyNamespaceUpdateToVuex(sbp('state/vuex/state'), update)
  })

  sbp('okTurtles.events/on', SERIOUS_ERROR, (error, { contractID }) => {
    console.error('Serious error', contractID, error)
    sbp('gi.ui/seriousErrorBanner', error)
    if (error?.name === 'ChelErrorForkedChain') {
      const rootState = sbp('state/vuex/state')
      if (!rootState.contracts[contractID]) {
        // If `rootState.contracts[contractID]` doesn't exist, it means we're no
        // longer subscribed to the contract. This could happen, e.g., if the
        // contract has since been released. In any case, the absence of
        // `rootState.contracts[contractID]` means that there's nothing to
        // left to recover.
        console.error('Forked chain detected. However, there is no contract entry.', { contractID }, error)
        return
      }
      const type = rootState.contracts[contractID].type || '(unknown)'
      console.error('Forked chain detected', { contractID, type }, error)

      const retry = confirm(L("The server's history for '{type}' has diverged from ours. This can happen in extremely rare circumstances due to either malicious activity or a bug.\n\nTo fix this, the contract needs to be resynced, and some recent events may be missing. Would you like to do so now?\n\n(If problems persist, please open the Troubleshooting page under the User Settings and resync all contracts.)", { type }))

      if (retry) {
        sbp('gi.ui/clearBanner')
        // If it's our identity contract, we need to log in again to be able
        // to propery decrypt all data, since that requires the user password
        ;((rootState.loggedIn?.identityContractID === contractID)
          ? sbp('gi.actions/identity/logout', null, true)
          : sbp('chelonia/contract/sync', contractID, { resync: true }))
          .catch((e) => {
            console.error('Error during re-sync', contractID, e)
            alert(L('There was a problem resyncing the contract: {errMsg}\n\nPlease see the Application Logs under User Settings for more details. The Troubleshooting page in User Settings may be another way to fix the problem.', { errMsg: e?.message || e }))
          })
      }
    }
    if (process.env.CI) {
      Promise.reject(error)
    }
  })

  // NOTE: setting 'EXPOSE_SBP' in production will make it easier for users to generate contract
  //       actions that they shouldn't be generating, which can lead to bugs or trigger the automated
  //       ban system. Only enable it if you know what you're doing and don't mind the risk.
  // IMPORTANT: setting 'window.sbp' must come *after* 'chelonia/configure' so that the Cypress
  //            tests don't attempt to use the contracts before they're ready!
  if (process.env.NODE_ENV === 'development' || window.Cypress || process.env.EXPOSE_SBP === 'true' || debugParam) {
    // In development mode this makes the SBP API available in the devtools console.
    window.sbp = sbp
  }

  // this is definitely very hacky, but we put it here since two events
  // (CONTRACT_IS_SYNCING)
  // can be called before the main App component is loaded (just after we call login)
  // and we don't yet have access to the component's 'this'
  const initialSyncs = { ephemeral: { debouncedSyncBanner () {}, syncs: [] } }
  const syncFn = function (contractID, isSyncing) {
    // Make it possible for Cypress to wait for contracts to finish syncing.
    if (isSyncing) {
      this.ephemeral.syncs.push(contractID)
      this.ephemeral.debouncedSyncBanner()
    } else if (this.ephemeral.syncs.includes(contractID)) {
      this.ephemeral.syncs = this.ephemeral.syncs.filter(id => id !== contractID)
    }
  }

  const initialSyncFn = syncFn.bind(initialSyncs)
  try {
    await sbp('translations/init', navigator.language)
    registerVideojsTranslations()
  } catch (e) {
    const errMsg = `Fatal error while initializing Group Income: ${e.name} - ${e.message}\n\nPlease report this bug here: ${ALLOWED_URLS.ISSUE_PAGE}`
    console.error(errMsg, e)
    alert(errMsg)
    return
  }

  // register service-worker
  hasAllRequiredFeatures && await Promise.race(
    [sbp('service-worker/setup'),
      new Promise((resolve, reject) => {
        setTimeout(() => {
          reject(new Error('Timed out setting up service worker'))
        }, 8e3)
      })]
  ).catch(e => {
    console.error('[main] Error setting up service worker', e)
    alert(L('Error while setting up service worker: {err}', { err: e.message }))
    if (process.env.CI || process.env.NODE_ENV === 'development') {
      // In development, we don't auto-refresh to avoid infinite loops and because it might remove useful information from the console.
      alert(L('Try refreshing the page'))
    } else {
      window.location.reload() // try again, sometimes it fixes it
    }
    throw e
  })

  // Clear the temporary files cache on app startup
  sbp('gi.db/filesCache/temporary/clear')

  // Vue 2 features that the app no longer uses. `@vue/compat` keeps each one working until it's turned off here,
  // which also hides mistakes that only show up in Vue 3. The list goes away together with `@vue/compat`.
  // The features of the template compiler are turned off in Gruntfile.js instead.
  // Reference: https://v3-migration.vuejs.org/migration-build.html#compat-configuration
  configureCompat({
    ATTR_ENUMERATED_COERCION: false,
    ATTR_FALSE_VALUE: false,
    COMPONENT_ASYNC: false,
    COMPONENT_FUNCTIONAL: false,
    COMPONENT_V_MODEL: false,
    CUSTOM_DIR: false,
    GLOBAL_DELETE: false,
    GLOBAL_OBSERVABLE: false,
    GLOBAL_SET: false,
    INSTANCE_ATTRS_CLASS_STYLE: false,
    INSTANCE_CHILDREN: false,
    INSTANCE_DELETE: false,
    INSTANCE_LISTENERS: false,
    INSTANCE_SCOPED_SLOTS: false,
    INSTANCE_SET: false,
    OPTIONS_BEFORE_DESTROY: false,
    OPTIONS_DATA_MERGE: false,
    OPTIONS_DESTROYED: false,
    RENDER_FUNCTION: false,
    TRANSITION_CLASSES: false,
    TRANSITION_GROUP_ROOT: false,
    WATCH_ARRAY: false
  })

  const app = createApp(App, { initialSyncs, initialSyncFn, syncFn })

  app.config.errorHandler = function (err, vm, info) {
    console.error(`uncaught Vue error in ${info}:`, err)
    // Fix for https://github.com/okTurtles/group-income/issues/684
    if (process.env.CI) throw err
  }

  // TODO: remove this at the end of the Vue 3 migration, together with `@vue/compat` (the source of most warnings).
  // Vue 3 also passes whole component instances and props to `console.warn()`, and our logger serializes everything
  // it receives (see `captureLogEntry()`), which can freeze the page for a while. Log the warnings as plain text instead.
  // Vue only emits warnings in development. Reference: https://vuejs.org/api/application.html#app-config-warnhandler
  if (process.env.NODE_ENV !== 'production') {
    app.config.warnHandler = (msg, vm, trace) => {
      console.warn(`[Vue warn]: ${msg}\n${trace}`)
    }
  }

  // All global registrations on the app happen here.
  app.use(router)
  app.use(store) // make all components aware of the store
  installAllowedUrls(app)

  // Global & Async Components
  installI18n(app)
  installLazyComponents(app)

  // Custom directives
  installVError(app)
  installVFocus(app)
  installVSafeHtml(app)

  // Vue plugins
  installVuePlugins(app)

  // The router resolves the first route asynchronously. Wait for it, so that `$route` is already correct
  // when the components are created.
  await router.isReady().catch(e => console.error('Error during the initial navigation:', e))

  app.mount('#app-mount')
}

startApp()
