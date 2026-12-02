'use strict'

import sbp from '@sbp/sbp'
import { cloneDeep } from 'turtledash'
import { GLOBAL_NOTIFICATION_SETTINGS_KEY } from '@model/contracts/shared/constants.js'
import getters from './getters.ts'
import Vue from 'vue'
import { GLOBAL_DASHBOARD_KEY } from '@utils/constants.ts'

const defaultState = {
  currentChatRoomIDs: {}, // { [groupId | 'global']: currentChatRoomId }
  pendingChatRoomIDs: {}, // { [groupId]: currentChatRoomId }
  chatRoomScrollPosition: {}, // [chatRoomID]: messageHash
  chatNotificationSettings: {} // { [chatRoomID | GLOBAL_NOTIFICATION_SETTINGS_KEY]: { messageNotification: MESSAGE_NOTIFY_SETTINGS | GLOBAL_MESSAGE_NOTIFY_SETTINGS, messageSound: MESSAGE_NOTIFY_SETTINGS | GLOBAL_MESSAGE_NOTIFY_SETTINGS } }
}

// mutations
const mutations = {
  setCurrentChatRoomId (state, { groupID, chatRoomID, isForGlobalDM = false }) {
    const rootState = sbp('state/vuex/state')

    if (isForGlobalDM) {
      Vue.set(state.currentChatRoomIDs, GLOBAL_DASHBOARD_KEY, chatRoomID || null)
    } else if (groupID && rootState[groupID]) {
      if (chatRoomID) {
        Vue.set(state.currentChatRoomIDs, groupID, chatRoomID)
      } else {
        Vue.set(state.currentChatRoomIDs, groupID, rootState[groupID].generalChatRoomId || null)
      }
      Vue.delete(state.pendingChatRoomIDs, groupID)
    } else {
      if (chatRoomID) {
        Vue.set(state.currentChatRoomIDs, rootState.currentGroupId, chatRoomID)
      } else {
        Vue.set(state.currentChatRoomIDs, rootState.currentGroupId, null)
      }
      Vue.delete(state.pendingChatRoomIDs, rootState.currentGroupId)
    }
  },
  setPendingChatRoomId (state, { groupID, chatRoomID }) {
    const rootState = sbp('state/vuex/state')
    const rootGetters = sbp('state/vuex/getters')

    if (rootGetters.isJoinedChatRoom(chatRoomID)) {
      mutations.setCurrentChatRoomId(state, { groupID, chatRoomID })
      return
    }

    if (groupID && rootState[groupID]) {
      if (chatRoomID) {
        Vue.set(state.pendingChatRoomIDs, groupID, chatRoomID)
      } else {
        Vue.set(state.pendingChatRoomIDs, groupID, null)
      }
    }
  },
  setChatRoomScrollPosition (state, { chatRoomID, messageHash }) {
    Vue.set(state.chatRoomScrollPosition, chatRoomID, messageHash)
  },
  deleteChatRoomScrollPosition (state, { chatRoomID }) {
    Vue.delete(state.chatRoomScrollPosition, chatRoomID)
  },
  setChatroomNotificationSettings (state, { chatRoomID, settings, isGlobal = false }) {
    if (isGlobal) {
      chatRoomID = GLOBAL_NOTIFICATION_SETTINGS_KEY
    }

    if (chatRoomID) {
      if (!state.chatNotificationSettings[chatRoomID]) {
        Vue.set(state.chatNotificationSettings, chatRoomID, {})
      }
      for (const key in settings) {
        Vue.set(state.chatNotificationSettings[chatRoomID], key, settings[key])
      }
    }
  }
}

export default ({
  state: () => cloneDeep(defaultState),
  getters,
  mutations
} as Record<string, any>)
