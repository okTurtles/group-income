'use strict'

import sbp from '@sbp/sbp'
import { HOURS_MILLIS } from '~/frontend/model/contracts/shared/time.ts'
import { NOTIFICATION_TYPE } from '@chelonia/lib/pubsub'
import { PUBSUB_INSTANCE } from './instance-keys.js'

sbp('okTurtles.events/on', NOTIFICATION_TYPE.VERSION_INFO, (versionInfo) => {
  // TODO REMOVEME: Transitional legacy version info support
  // The GI_VERSION field has been renamed, but kept here in the
  // check for backwards-compatibility.
  // This fallback (` || versionInfo.GI_VERSION`) should be removed in a future release
  if ((versionInfo.appVersion || versionInfo.GI_VERSION) === process.env.APP_VERSION) {
    // No refresh necessary, we're already at the latest version
    sessionStorage.removeItem(NOTIFICATION_TYPE.VERSION_INFO)
    return
  }

  console.info('New Group Income version available:', versionInfo)
  // TODO: allow the user to manually reload the page later.
  try {
    // Store the current VERSION_INFO in session storage to prevent infinite
    // reload loops
    const existingSerialized = sessionStorage.getItem(NOTIFICATION_TYPE.VERSION_INFO)
    if (existingSerialized) {
      const existingVersionInfo = JSON.parse(existingSerialized)
      if (
        Array.isArray(existingVersionInfo) &&
        !(Date.now() - existingVersionInfo[0] >= 2.5 * HOURS_MILLIS) &&
        // TODO REMOVEME: Transitional legacy version info support
        // The GI_VERSION field has been renamed, but kept here in the
        // check for backwards-compatibility.
        // This fallback (` || .GI_VERSION`) should be removed in a future release
        (versionInfo.appVersion || versionInfo.GI_VERSION) === (existingVersionInfo[1].appVersion || existingVersionInfo[1].GI_VERSION)
      ) {
        console.warn('[NOTIFICATION_TYPE.VERSION_INFO] A different Group Income version is available, but reloading has failed to address it', { existingVersionInfo, versionInfo })
        return
      }
    }

    sessionStorage.setItem(NOTIFICATION_TYPE.VERSION_INFO, JSON.stringify([Date.now(), versionInfo]))
  } catch (e) {
    console.error('[NOTIFICATION_TYPE.VERSION_INFO] Error in handler', e)
  }
  // Prevent the client from trying to reconnect when the page starts unloading.
  sbp('okTurtles.data/get', PUBSUB_INSTANCE)?.destroy()
  window.location.reload()
})
