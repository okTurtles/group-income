import { defineAsyncComponent, h, type App } from 'vue'
import ErrorModal from '@views/containers/loading-error/ErrorModal.vue'
import ErrorPage from '@views/containers/loading-error/ErrorPage.vue'
import LoadingModal from '@views/containers/loading-error/LoadingModal.vue'
import LoadingModalFullScreen from '@views/containers/loading-error/LoadingBaseModal.vue'
import LoadingPage from '@views/containers/loading-error/LoadingPage.vue'

type LazyImport = () => Promise<Record<string, unknown>>;
type LazyOptions = { loading?: unknown, error?: unknown };

// Filled by the addLazyComponent(), addLazyModal() and addLazyModalFullScreen() calls at the end of this file,
// and registered globally by installLazyComponents().
const lazyComponents: Record<string, ReturnType<typeof asyncHandler>> = {}

// See https://v2.vuejs.org/v2/guide/components-dynamic-async.html#Async-Components
function asyncHandler (lazyImport: LazyImport, { loading, error }: LazyOptions = {}) {
  return () => ({
    // HACK: sometimes a bundler bug makes it necessary to use
    // `.then(m => m.default ?? m)` when importing a module with `import()`.
    component: lazyImport().then(m => m.default ?? m),
    loading,
    error
  })
}

export function addLazyComponent (name: string, lazyImport: LazyImport, { loading, error }: LazyOptions = {}) {
  lazyComponents[name] = asyncHandler(lazyImport, { loading, error })
}

export function installLazyComponents (app: App) {
  for (const name in lazyComponents) {
    app.component(name, lazyComponents[name] as any)
  }
}

export function addLazyModal (name: string, lazyImport: LazyImport) {
  addLazyComponent(name, lazyImport, {
    loading: LoadingModal,
    error: ErrorModal
  })
}

export function addLazyModalFullScreen (name: string, lazyImport: LazyImport) {
  addLazyComponent(name, lazyImport, {
    loading: LoadingModalFullScreen,
    error: ErrorModal
  })
}

/*
Returns a route component that shows the `loading` and `error` components while the page is loaded.
Vue Router doesn't support `defineAsyncComponent()` for routes, so the result is wrapped in another component:
https://router.vuejs.org/guide/advanced/lazy-loading.html

WARNING: Components loaded with this strategy will **not** have access to in-component guards,
such as `beforeRouteEnter`, `beforeRouteUpdate`, and `beforeRouteLeave`. If you need to use
these, you must either use route-level guards instead or lazy-load the component directly, without
handling loading state.
*/
export function lazyPage (
  lazyImport: LazyImport,
  { loading = LoadingPage, error = ErrorPage }: LazyOptions = {}
): Fn {
  // Created only once, so that routes that use the same page also share its component instance.
  const asyncPage = defineAsyncComponent({
    loader: () => lazyImport().then((m: any) => m.default ?? m),
    loadingComponent: loading as any,
    errorComponent: error as any
  })

  const page = { name: 'LazyPage', render: () => h(asyncPage) }

  return () => Promise.resolve(page)
}

addLazyModal('AccountRemovalModal', () => import('../views/containers/user-settings/AccountRemovalModal.vue'))
addLazyModal('ChatMembersAllModal', () => import('../views/containers/chatroom/ChatMembersAllModal.vue'))
addLazyModal('CreateNewChannelModal', () => import('../views/containers/chatroom/CreateNewChannelModal.vue'))
addLazyModal('DeleteChannelModal', () => import('../views/containers/chatroom/DeleteChannelModal.vue'))
addLazyModal('EditChannelDescriptionModal', () => import('../views/containers/chatroom/EditChannelDescriptionModal.vue'))
addLazyModal('EditChannelNameModal', () => import('../views/containers/chatroom/EditChannelNameModal.vue'))
addLazyModal('ChatNotificationSettingsModal', () => import('../views/containers/chatroom/ChatNotificationSettingsModal.vue'))
addLazyModal('GroupLeaveModal', () => import('../views/containers/group-settings/GroupLeaveModal.vue'))
addLazyModal('GroupDeletionModal', () => import('../views/containers/group-settings/GroupDeletionModal.vue'))
addLazyModal('InvitationLinkModal', () => import('../views/containers/group-settings/InvitationLinkModal.vue'))
addLazyModal('LeaveChannelModal', () => import('../views/containers/chatroom/LeaveChannelModal.vue'))
addLazyModal('LoginModal', () => import('../views/containers/access/LoginModal.vue'))
addLazyModal('LoginErrorModal', () => import('../views/containers/access/LoginErrorModal.vue'))
addLazyModal('NotificationModal', () => import('../views/containers/notifications/NotificationModal.vue'))
addLazyModal('PasswordModal', () => import('../views/containers/access/PasswordModal.vue'))
addLazyModal('SignupModal', () => import('../views/containers/access/SignupModal.vue'))
addLazyModal('Prompt', () => import('../views/components/modal/Prompt.vue'))
addLazyModal('SendThankYouModal', () => import('../views/containers/payments/SendThankYouModal.vue'))
addLazyModal('ThankYouNoteModal', () => import('../views/containers/payments/ThankYouNoteModal.vue'))
addLazyModal('AvatarEditorModal', () => import('../views/components/avatar-editor/AvatarEditorModal.vue'))
addLazyModal('ImageViewerModal', () => import('../views/containers/chatroom/image-viewer/ImageViewerModal.vue'))
addLazyModal('VideoViewerModal', () => import('../views/containers/chatroom/video-viewer/VideoViewerModal.vue'))
addLazyModalFullScreen('GroupCreationModal', () => import('../views/containers/group-settings/GroupCreationModal.vue'))
addLazyModalFullScreen('GroupJoinModal', () => import('../views/containers/group-settings/GroupJoinModal.vue'))
addLazyModalFullScreen('GroupMembersAllModal', () => import('../views/containers/dashboard/GroupMembersAllModal.vue'))
addLazyModalFullScreen('IncomeDetails', () => import('../views/containers/contributions/IncomeDetails.vue'))

addLazyComponent('AddMembers', () => import('../views/containers/proposals/AddMembers.vue'))
addLazyComponent('ChangeVotingRules', () => import('../views/containers/proposals/ChangeVotingRules.vue'))
addLazyComponent('MincomeProposal', () => import('../views/containers/proposals/Mincome.vue'))
addLazyComponent('DistributionDateProposal', () => import('../views/containers/proposals/DistributionDate.vue'))
addLazyComponent('PaymentsHistoryModal', () => import('../views/containers/payments/PaymentsHistoryModal.vue'))
addLazyComponent('RemoveMember', () => import('../views/containers/proposals/RemoveMember.vue'))
addLazyComponent('GenericProposal', () => import('../views/containers/proposals/GenericProposal.vue'))
addLazyModalFullScreen('PropositionsAllModal', () => import('../views/containers/proposals/PropositionsAllModal.vue'))

addLazyComponent('PaymentDetail', () => import('../views/containers/payments/PaymentDetail.vue'))
addLazyComponent('RecordPayment', () => import('../views/containers/payments/RecordPayment.vue'))
addLazyComponent('SendPaymentsViaLightning', () => import('../views/containers/payments/SendPaymentsViaLightning.vue'))
addLazyComponent('ExportPaymentsModal', () => import('../views/containers/payments/ExportPaymentsModal.vue'))

addLazyComponent('NotificationSettings', () => import('../views/containers/user-settings/NotificationSettings.vue'))
addLazyComponent('AppLogs', () => import('../views/containers/user-settings/AppLogs.vue'))
addLazyComponent('NewDirectMessageModal', () => import('../views/containers/chatroom/NewDirectMessageModal.vue'))
addLazyComponent('Placeholder', () => import('../views/containers/user-settings/Placeholder.vue'))
addLazyComponent('Troubleshooting', () => import('../views/containers/user-settings/Troubleshooting.vue'))
addLazyComponent('UserProfile', () => import('../views/containers/user-settings/UserProfile.vue'))
addLazyComponent('Acknowledgements', () => import('../views/containers/user-settings/Acknowledgements.vue'))

// TODO Remove after design test period.
addLazyComponent('DSModalFullscreen', () => import('../views/containers/design-system/DSModalFullscreen.vue'))
addLazyComponent('DSModalNested', () => import('../views/containers/design-system/DSModalNested.vue'))
addLazyComponent('DSModalQuery', () => import('../views/containers/design-system/DSModalQuery.vue'))
// addLazyComponent('TimeTravel', () => import('../views/containers/navigation/TimeTravel.vue'))
