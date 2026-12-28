'use strict'

import sbp from '@sbp/sbp'
import { cloneDeep } from 'turtledash'
import { GLOBAL_NOTIFICATION_SETTINGS_KEY } from '@model/contracts/shared/constants.js'
import getters from './getters.ts'

const defaultState = {
  currentChatRoomIDs: {}, // { [groupId]: currentChatRoomId }
  pendingChatRoomIDs: {}, // { [groupId]: currentChatRoomId }
  chatRoomScrollPosition: {}, // [chatRoomID]: messageHash
  chatNotificationSettings: {} // { [chatRoomID | GLOBAL_NOTIFICATION_SETTINGS_KEY]: { messageNotification: MESSAGE_NOTIFY_SETTINGS | GLOBAL_MESSAGE_NOTIFY_SETTINGS, messageSound: MESSAGE_NOTIFY_SETTINGS | GLOBAL_MESSAGE_NOTIFY_SETTINGS } }
}

// mutations
const mutations = {
  setCurrentChatRoomId (state, { groupID, chatRoomID }) {
    const rootState = sbp('state/vuex/state')

    if (groupID && rootState[groupID]) {
      if (chatRoomID) {
        state.currentChatRoomIDs[groupID] = chatRoomID
      } else {
        state.currentChatRoomIDs[groupID] = rootState[groupID].generalChatRoomId || null
      }
      delete state.pendingChatRoomIDs[groupID]
    } else {
      if (chatRoomID) {
        state.currentChatRoomIDs[rootState.currentGroupId] = chatRoomID
      } else {
        state.currentChatRoomIDs[rootState.currentGroupId] = null
      }
      delete state.pendingChatRoomIDs[rootState.currentGroupId]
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
        state.pendingChatRoomIDs[groupID] = chatRoomID
      } else {
        state.pendingChatRoomIDs[groupID] = null
      }
    }
  },
  setChatRoomScrollPosition (state, { chatRoomID, messageHash }) {
    state.chatRoomScrollPosition[chatRoomID] = messageHash
  },
  deleteChatRoomScrollPosition (state, { chatRoomID }) {
    delete state.chatRoomScrollPosition[chatRoomID]
  },
  setChatroomNotificationSettings (state, { chatRoomID, settings, isGlobal = false }) {
    if (isGlobal) {
      chatRoomID = GLOBAL_NOTIFICATION_SETTINGS_KEY
    }

    if (chatRoomID) {
      if (!state.chatNotificationSettings[chatRoomID]) {
        state.chatNotificationSettings[chatRoomID] = {}
      }
      for (const key in settings) {
        state.chatNotificationSettings[chatRoomID][key] = settings[key]
      }
    }
  }
}

export default ({
  state: () => cloneDeep(defaultState),
  getters,
  mutations
} as Record<string, any>)
