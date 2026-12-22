<template lang='pug'>
#app(
  data-test='app'
  :class='appClasses'
  :data-sync='ephemeral.syncs'
  :data-logged-in='ephemeral.finishedLogin'
  :data-ready='ephemeral.ready'
)
  app-styles
  banner-general(ref='bannerGeneral' @announce='setBannerAnnouncement')
  //- The general banner's live region. Unlike the banner, it is always rendered, because a live region
  //- inserted together with its content often isn't announced. Visually hidden and out of the grid.
  .sr-only(
    data-test='bannerLiveRegion'
    role='status'
    aria-live='polite'
    aria-atomic='true'
    v-text='ephemeral.bannerAnnouncement'
  )
  navigation.l-navigation(v-if='showNav')
  router-view.l-page(v-if='ephemeral.ready')
  modal.l-modal
  toast-container(area='app-global')
  background-sounds
</template>

<script>
import sbp from '@sbp/sbp'
import { L } from '@common/common.js'
import { CONTRACT_IS_SYNCING } from '@chelonia/lib/events'
import { connectionBannerContent, createConnectionBannerController } from '@controller/connectionBanner.ts'
import { requestConnectionRestart, restartConnectionInBackground } from '@controller/connectionStatus.ts'
import router from '@controller/router.ts'
import { SETTING_CURRENT_USER } from '@model/database.ts'
import hasAllRequiredFeatures from '@model/featureCheck.ts'
import notificationsMixin from '@model/notifications/mainNotificationsMixin.ts'
import { setupNativeNotificationsListeners } from '@model/notifications/nativeNotification.ts'
import { CONNECTION_STATUS_SELECTOR } from '@utils/constants.ts'
import { LOGIN_COMPLETE, LOGIN_ERROR, LOGOUT, CONTRACT_SYNCS_RESET, CONNECTION_STATUS_CHANGED, OFFLINE, ONLINE, OPEN_MODAL, RECONNECTING, RECONNECTION_FAILED, SWITCH_GROUP, THEME_CHANGE } from '@utils/events.js'
import FaviconBadge from '@utils/faviconBadge.ts'
import { showNavMixin } from '@view-utils/misc.ts'
import { getTextSizeAlias } from '@view-utils/textSizes.ts'
import IdleVue from 'idle-vue'
import Vue from 'vue'
import { mapGetters, mapMutations, mapState } from 'vuex'
import AppStyles from '@components/AppStyles.vue'
import BannerGeneral from '@components/banners/BannerGeneral.vue'
import Modal from '@components/modal/Modal.vue'
import BackgroundSounds from '@components/sounds/Background.vue'
import Navigation from '@containers/navigation/Navigation.vue'
import ToastContainer from '@containers/toast/ToastContainer.vue'

export default {
  name: 'App',
  mixins: [notificationsMixin, showNavMixin],
  props: {
    // Defined in main.ts, which uses them to track syncs until this component is mounted
    initialSyncs: Object,
    initialSyncFn: Function,
    syncFn: Function
  },
  components: {
    AppStyles,
    BackgroundSounds,
    BannerGeneral,
    Navigation,
    Modal,
    ToastContainer
  },
  data () {
    return {
      ephemeral: {
        syncs: [],
        // TODO/REVIEW page can load with already loggedin. -> this.$store.state.loggedIn ? 'yes' : 'no'
        finishedLogin: 'no',
        debouncedSyncBanner: null,
        isCorrupted: false, // TODO #761
        ready: false,
        // Text of the banner's live region (see the template). The region can't be in
        // BannerGeneral, which is only rendered while it has a message
        bannerAnnouncement: ''
      }
    }
  },
  created () {
    sbp('okTurtles.events/on', CONTRACT_SYNCS_RESET, (currentSyncs) => {
      this.ephemeral.syncs = currentSyncs
    })
  },
  mounted () {
    let oldIdentityContractID = null // lets us know if there's a previously logged in user
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)') || {}
    if (reducedMotionQuery.matches || this.isInCypress) {
      this.setReducedMotion(true)
    }
    const { bannerGeneral } = this.$refs
    sbp('okTurtles.data/set', 'BANNER', bannerGeneral) // make it globally accessible
    if (!hasAllRequiredFeatures) {
      this.removeLoadingAnimation()
      sbp('gi.ui/prompt', {
        heading: L('Unsupported browser'),
        question: L("This browser doesn't support all features required to use Group Income. Please try a different browser.")
      })
      return
    }
    // display a self-clearing banner that shows up after we've taken 2 or more seconds
    // to sync a contract.
    this.ephemeral.debouncedSyncBanner = bannerGeneral.debouncedShow({
      // we can't actually show in the global banner what contract is syncing because doing
      // so would involve having to repeatedly call the message() function, and if there
      // were other danger banners that needed to take precedence they would get covered
      message: () => L('Loading events from server...'),
      icon: 'wifi',
      seconds: 2,
      clearWhen: () => !this.ephemeral.syncs.length
    })
    this.ephemeral.syncs = this.initialSyncs.ephemeral.syncs
    if (this.ephemeral.syncs.length) {
      this.ephemeral.debouncedSyncBanner()
    }
    sbp('okTurtles.events/off', CONTRACT_IS_SYNCING, this.initialSyncFn)
    sbp('okTurtles.events/on', CONTRACT_IS_SYNCING, this.syncFn.bind(this))
    sbp('okTurtles.events/on', LOGIN_COMPLETE, () => {
      setupNativeNotificationsListeners()

      const state = sbp('state/vuex/state')
      if (!state.loggedIn) {
        console.warn('Received LOGIN_COMPLETE event but there state.loggedIn is not an object')
        return
      }
      this.ephemeral.finishedLogin = 'yes'

      if (this.$store.state.currentGroupId) {
        this.initOrResetPeriodicNotifications()
        this.checkAndEmitOneTimeNotifications()
      }
      // NOTE: should set IdleVue plugin here because state could be replaced while logging in
      Vue.use(IdleVue, { store: this.$store, idleTime: 2 * 60 * 1000 }) // 2 mins of idle config
    })

    // The following are event handlers that affect the root application state.
    // These event handlers should be as simple as possible and put here as a
    // last resort. Event handlers that don't need access to anything defined
    // in this context should be placed in a more appropriate location that is
    // closer semantically to the event (for example, things related to user
    // sessions should go into `app/identity.ts` or be an import there).
    sbp('okTurtles.events/on', LOGOUT, () => {
      const state = sbp('state/vuex/state')
      if (!state.loggedIn) return
      this.ephemeral.finishedLogin = 'no'
      // Stop timers related to periodic notifications or persistent actions.
      sbp('gi.periodicNotifications/clearStatesAndStopTimers')
      sbp('gi.db/settings/delete', state.loggedIn.identityContractID).catch(e => {
        console.error('Logout event: error deleting settings')
      })
      sbp('state/vuex/reset')
      router.currentRoute.path !== '/' && router.push({ path: '/' }).catch(console.error)
    })
    sbp('okTurtles.events/once', LOGIN_ERROR, () => {
      // Remove the loading animation that sits on top of the Vue app, so that
      // users can properly interact with the app for a follow-up action.
      this.removeLoadingAnimation()
    })
    sbp('okTurtles.events/on', SWITCH_GROUP, ({ contractID, isNewlyCreated }) => {
      this.initOrResetPeriodicNotifications()
      this.checkAndEmitOneTimeNotifications()
    })
    sbp('okTurtles.events/on', ONLINE, () => {
      const state = sbp('state/vuex/state')
      if (state.loggedIn) {
        sbp('service-worker/setup-push-subscription').catch(e => {
          console.error('came back online, tried to report push subscription, but got:', e)
        })
      }
    })
    // The connection banner follows the service worker's connection status,
    // which is queried right away (so that it's also shown in tabs opened
    // during an outage), whenever the service worker broadcasts a change,
    // and periodically while the tab is visible.
    const connectionBanner = createConnectionBannerController({
      getStatus: () => sbp(CONNECTION_STATUS_SELECTOR),
      isOnline: () => navigator.onLine !== false,
      isVisible: () => document.visibilityState === 'visible',
      onChange: (kind) => {
        const content = connectionBannerContent(kind, { legacy: connectionBanner.legacy, retry: retryConnection })
        if (content) sbp('gi.ui/showConnectionBanner', content.message, content.icon, content.action)
        else sbp('gi.ui/clearConnectionBanner')
      }
    })
    // "Retry now": the banner then follows the status (`connecting`, then
    // `open` or back to `reconnecting`)
    const retryConnection = () => requestConnectionRestart('retry-button')
      .then(() => connectionBanner.refresh())
      .catch((e) => {
        console.warn('[connection banner] Could not restart the reconnection cycle', e)
        sbp('gi.ui/toast', 'app-global', {
          message: L('Could not retry; please refresh the page.'),
          variant: 'error'
        })
      })
    sbp('okTurtles.events/on', CONNECTION_STATUS_CHANGED, (status) => connectionBanner.apply(status))
    // The banner follows these events with older service workers, which
    // don't provide the connection status; otherwise they trigger a query
    for (const eventName of [OFFLINE, ONLINE, RECONNECTING, RECONNECTION_FAILED]) {
      sbp('okTurtles.events/on', eventName, () => connectionBanner.onLegacyEvent(eventName))
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      // If the connection is down, the service worker starts a new
      // reconnection cycle, with short delays: whoever looks at the tab may
      // be waiting for it (unless it already started one less than
      // `CONNECTION_DEGRADED_GRACE` ago, see `reconnectionPolicy.ts`). Sent
      // before the query, which then gets the new state (`connecting`).
      restartConnectionInBackground('tab-visible')
      connectionBanner.refresh()
    })
    window.addEventListener('online', () => connectionBanner.refresh())
    window.addEventListener('offline', () => connectionBanner.refresh())
    connectionBanner.start()

    if (this.ephemeral.isCorrupted) {
      const baseRoute = sbp('controller/router').options.base
      sbp('gi.ui/dangerBanner',
        L('Your app seems to be corrupted. Please {a_}re-sync your app data.{_a}', {
          'a_': `<a class="link" href="${baseRoute}/user-settings/troubleshooting">`,
          '_a': '</a>'
        }),
        'times-circle'
      )
    }

    sbp('okTurtles.events/emit', THEME_CHANGE, this.$store.state.settings.themeColor)
    this.setBadgeOnTab()

    // Now that the app is ready, we proceed to call /login (which will restore
    // the user's session, if they are already logged in)
    // Since this is asynchronous, we must check this.ephemeral.finishedLogin
    // to ensure that we don't override user interactions that have already
    // happened (an example where things can happen this quickly is in the
    // tests).
    ;(async () => {
      try {
        const identityContractID = await sbp('gi.db/settings/load', SETTING_CURRENT_USER)
        oldIdentityContractID = identityContractID
        if (identityContractID && this.ephemeral.finishedLogin !== 'yes') {
          // Calling login could result in a prompt in case of an error; if the
          // loading animation is visible, it'll hide the prompt. We remove it,
          // so that it's possible to interact with the prompt.
          const removeHandler = sbp('okTurtles.events/once', OPEN_MODAL, () => {
            this.removeLoadingAnimation()
          })
          await sbp('gi.app/identity/login', { identityContractID })
          removeHandler()
          await sbp('chelonia/contract/wait', identityContractID)
        }
        this.removeLoadingAnimation()
      } catch (e) {
        this.removeLoadingAnimation()
        oldIdentityContractID && sbp('appLogs/clearLogs', oldIdentityContractID).catch(e => {
          console.error('[main] Error clearing logs for old session', oldIdentityContractID, e)
        }) // https://github.com/okTurtles/group-income/issues/2194
        const errMsg = e?.message || String(e)
        console.error(`[main] caught ${e?.name} while fetching settings or handling a login error: ${errMsg}`, e)
        sbp('okTurtles.events/emit', OPEN_MODAL, 'LoginErrorModal', null, { errorMessage: errMsg })
      } finally {
        // Event after login-error occurs, the main page content should be shown instead of blank screen. Hence, placing it here instead of at the end of the try block.
        this.ephemeral.ready = true
      }
    })()
  },
  computed: {
    ...mapGetters([
      'groupsByName',
      'ourUnreadMessages',
      'totalUnreadNotificationCount',
      'isDarkTheme',
      'fontSize'
    ]),
    ...mapState(['contracts']),
    ourUnreadMessagesCount () {
      return Object.keys(this.ourUnreadMessages)
        .map(cId => (this.ourUnreadMessages[cId].unreadMessages).length)
        .reduce((a, b) => a + b, 0)
    },
    shouldSetBadge () {
      return this.ourUnreadMessagesCount + this.totalUnreadNotificationCount > 0
    },
    appClasses () {
      return [{
        'l-with-navigation': this.showNav,
        'l-no-navigation': !this.showNav,
        'js-reducedMotion': this.$store.state.settings.reducedMotion,
        'is-dark-theme': this.isDarkTheme
      }, `has-text-size-${getTextSizeAlias(this.fontSize)}`]
    },
    isInCypress () {
      return !!window.Cypress
    }
  },
  methods: {
    ...mapMutations([
      'setReducedMotion'
    ]),
    setBadgeOnTab () {
      FaviconBadge.setBubble(this.shouldSetBadge)
    },
    setBannerAnnouncement (text) {
      this.ephemeral.bannerAnnouncement = text
    },
    removeLoadingAnimation () {
      // remove the minimal loading animation in index.html
      const loadingScreenEl = document.querySelector('#main-loading-screen')
      loadingScreenEl && loadingScreenEl.remove()
    }
  },
  watch: {
    shouldSetBadge (to, from) {
      this.setBadgeOnTab()
    }
  }
}
</script>
