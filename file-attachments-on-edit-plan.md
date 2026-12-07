# Plan: File attachments in message edit mode (#3115)

> Source of truth for behavior: `file-attachments-on-edit-spec.md` (project root).

## Context

Issue #3115: the edit UI used to let users attach files, but they were silently dropped. #3172 hid the attach
button and ignored pasted files in edit mode instead of fixing it. The contract's `editMessage` rejects any
attachment data (its `objectOf` validator is strict). Also, while editing, the message's attachments stay visible as
download cards under the edit box, and attachment-only messages offer **Edit** but render no edit box.

Outcome: in edit mode, a message's attachments appear in the composer-style gallery inside the edit box (step 1).
The user can add files (button + paste) and remove existing ones, and saving updates text and attachments in one
contract action, with clear errors on failure (step 2).

Decisions already made (spec §5): drag & drop keeps going to the main composer; no voice recording in edit mode;
Save is disabled if the result would be empty; attachment-only changes show "(edited)". Note that spec §3.2 step 6
still recommends routing drops to the edit box. This plan follows the decision instead and leaves drag & drop
unchanged.

## Phase 1: Step 1, display existing attachments in the edit box (done)

Implemented in `6e9a89eb8`, `49659ab4a` and `a7df44c96`, plus a final CSS class cleanup in `ChatAttachmentPreview.vue`.
The implementation differs from the original draft: instead of loading preview URLs in the edit box, it reuses the
object URLs the message's own `ChatAttachmentPreview` already created. No new helper, loading states or network
requests were needed.

1. **`MessageBase.vue`**
   - Computed `showEditSendArea`: `isEditing && Boolean(text || hasAttachments)`, so attachment-only messages open the
     edit box. `defaultText` is `swapMentionIDForDisplayname(text || '')`.
   - The download cards (`chat-attachment-preview(ref='messageAttachmentPreview')`) stay mounted while editing and are
     only hidden with the global `.is-hidden` class, so their object URLs stay alive for the edit box to reuse.
     Pinned styling is also hidden while editing.
   - `getAttachmentListForEditing()`: takes the list from the hidden preview's `getAttachmentListForEditing()` and
     sorts it with `sortAttachmentsByType(list, true)`. Passed to `send-area` as `:defaultAttachments`.
   - `onMessageEdited`: compares against `(this.text || '')`, so saving an unchanged attachment-only message doesn't
     mark it edited.
2. **`ChatAttachmentPreview.vue`**
   - `getAttachmentListForEditing()`: returns copies of the message's attachments with `url` set to the matching
     entry in `mediaObjectURLList` (looked up by index in `sortedAttachments[fileType]`), or `''` if none is loaded.
   - Non-download gallery: `media-preview-in-text-area` when `shouldUseMediaCard(entry)` (media with a `url`);
     otherwise a default file card. This covers non-media files and media whose URL wasn't loaded (e.g. a video or
     audio that was never played). Keys come from `getAttachmentId` (`downloadData.manifestCid`, then `url`, then name).
   - Both remove buttons emit `remove` with the entry object, not its `url` (existing non-media entries all have `url: ''`).
3. **`file-attachment/file-attachment-utils.ts`** (new): `sortAttachmentsByType(list, deprioritizeMediaWithoutURL)`.
   Order is video → image → audio → non-media; with the flag set, media without a `url` goes last. Also used by the
   composer's `fileAttachmentHandler`.
4. **`SendArea.vue`**
   - Edit-mode props grouped: `isEditing`, `defaultText`, `defaultAttachments`.
   - `initializeTextArea()` branches on `isEditing`. Edit mode never loads the composer draft. It shallow-copies
     `defaultAttachments` into `ephemeral.attachments`, so removing an entry doesn't mutate the message's attachments.
   - `getObjectURLstoRevoke(attachments)`: in edit mode, only entries without `downloadData` (newly added files) are
     revoked, since existing entries' URLs belong to the message's preview. In the main composer, all URLs are
     revoked as before. Used by `removeAttachment`, `clearAllAttachments` and `beforeDestroy`.
   - `removeAttachment(entry)`: finds the entry with `indexOf` instead of matching by `url`.
   - Computed `shouldEnableEditSaveBtn`: Save is enabled only when the edit box is non-empty (`isActive`) and the text
     or the attachment list (compared by `manifestCid`, then `url`, in order) differs from the original.
   - Remove buttons already show on existing entries. Per the step-1 rule, removing one only changes the gallery and
     the Save button state; nothing is saved until Phase 3.

## Phase 2: Step 2, contract support (one commit, together with Phase 3 or just before it)

6. **`frontend/model/contracts/shared/types.ts`:** extract the attachment item validator from `messageType` (lines
   67–80) into an exported `attachmentType`, and use it in `messageType`.
7. **New pure module `frontend/model/contracts/shared/attachments.ts`** (bundled into the pinned contract):
   - `getRemovedAttachmentCids(oldAttachments, newAttachments)`: used by `ChatMain.editMessage` (item 11) to build
     `removedManifestCids`.
   - `hasDuplicateAttachmentCids(attachments)`: used by `editMessage`'s `validate`.
8. **`frontend/model/contracts/chatroom.ts`, `gi.contracts/chatroom/editMessage`** (line 412):
   - Changed from the original draft: the client sends the removed CIDs, as `deleteMessage` does. The contract state
     only keeps the latest `CHATROOM_MAX_MESSAGES` (20) messages, so `process` can't reliably compare the old and
     new attachment lists for an older message.
   - `validate` (function form): `attachments: optional(arrayOf(attachmentType))` (the full list after the edit,
     only sent when it changed) and `removedManifestCids: optional(arrayOf(stringMax(MAX_HASH_LEN)))`. It rejects
     duplicate CIDs. No empty-result check: as before, that is UI-only (`isActive` disables Save).
   - `process`: when `data.attachments` is present, set it (`cloneDeep` per copy) or delete `message.attachments`
     in both `state.messages` and `state.pinnedMessages`.
   - `sideEffect`: before the existing early return, delete `data.removedManifestCids` with `deleteEncryptedFiles`
     (`shouldDeleteFile` and `shouldDeleteToken` both `me === innerSigningContractID`), logging errors.

## Phase 3: Step 2, UI for adding and removing (same commit as Phase 2)

9. **`SendArea.vue`**
   - Edit toolbar attach button and `handlePaste` without the `!this.isEditing` guard: **already done in
     `3a84433cf`**, ahead of this phase. Until the save flow below lands, files pasted or attached in edit mode show
     in the gallery but aren't saved.
   - Already covered by Phase 1: removal of existing entries (staged in `ephemeral.attachments`), `isActive`
     (text or any attachment), `shouldEnableEditSaveBtn`, and URL ownership via `getObjectURLstoRevoke`.
   - `sendMessage()` in edit mode emits `('send', text, attachments, attachmentsChanged)`: the full list after the
     edit (existing entries have `downloadData`, new ones don't) and the `isAttachmentListEdited` computed, which
     `shouldEnableEditSaveBtn` also uses. The composer emit is unchanged.
   - Edit mode stays draft-free: `saveOrDeleteMessageDraft` already returns early.
10. **`MessageBase.vue`:** `onMessageEdited(newText, attachments, attachmentsChanged)` emits `message-edited` when the
    text changed (compared against `this.text || ''`) or `attachmentsChanged`. **`Message.vue`:** forward all three arguments.
11. **`ChatMain.vue`, `editMessage(message, newText, attachments, attachmentsChanged)`.** Reuses
    `checkAndCompressImages`, `gi.actions/identity/uploadFiles`, `gi.actions/identity/removeFiles`,
    `updateContractMessage` and `findMessageIdx`.
    - Split `attachments` by `downloadData`: kept = entries with it, new = entries without.
    - Upload new files first. On failure: toast (`L('Couldn\'t upload your attachments. Please try again.')`), keep
      edit open.
    - Object URLs: the edit box's URLs belong to `SendArea` (revoked in its `beforeDestroy`), so `ChatMain` doesn't
      revoke them. `checkAndCompressImages(list, { revokeOriginalURLs: false })` keeps the originals alive in case
      saving fails; only the compressed images' URLs (created by `ChatMain`) are revoked after the upload.
    - Build `attachments` from the latest message state at save time (kept entries still on the message, so no `url`
      key and no re-adding an attachment deleted meanwhile, then the uploaded ones). Send `attachments` only if
      `attachmentsChanged`, with `removedManifestCids = getRemovedAttachmentCids(latest.attachments, keptAttachments)`.
    - If the edit action fails after a successful upload: best-effort `removeFiles` on the uploaded CIDs, then the
      existing toast, and edit stays open.
    - On success: patch `attachments` as well as `text` in `updateContractMessage` / `forEachMessageList` (skipped if
      the list changed meanwhile, e.g. the edit event already arrived), and close the edit.
12. **`ChatAttachmentPreview.vue` (download mode): handle attachments added by an edit.** Its `sortedAttachments`
    watcher only handled a media list getting shorter, so media added by an edit stayed on the loading placeholder
    (confirmed manually). Fix:
    - The watcher matches URLs to attachments by `getAttachmentId`: keeps the URLs of remaining entries, revokes the
      removed ones' URLs, and loads URLs only for new entries (re-checking the entry's index once loaded).
    - The per-attachment loading moved from `initMediaObjectURLLists` into `retrieveMediaObjectURL` (shared by both).
      `initMediaObjectURLLists` discards its results if the list changed while loading.
    - The `DELETE_ATTACHMENT` listener is registered regardless of `hasMediaAttachments`, since a message can gain
      its first media through an edit.

## Phase 4: Tests and versioning

13. **Cypress (`test/cypress/integration/group-chat-message.spec.js`):**
    - **Rewrite** `'user1 pastes a file while editing a message, and it is ignored'` (line 676). It asserts the old
      behavior. The pasted file should now appear in the edit gallery, and Cancel should discard it.
      **This test fails as of `3a84433cf`**, which removed the paste guard early, so its
      `.c-attachment-container should not.exist` check no longer holds. Rewrite it before this branch's PR runs CI,
      even if the rest of Phase 4 comes later.
    - Add: an image + file message → Edit → gallery shown, download cards gone → Cancel → cards back.
    - Add: attachment-only message → Edit opens the edit box, and a draft in the main composer doesn't leak into it.
    - Add: Edit → `attachFile` (existing `cypress-file-upload` usage, line 413) → Save → visible to user2.
      Edit → remove → Cancel keeps it. Edit → remove → Save removes it for both users.
    - Add `data-test` hooks as needed (edit-gallery remove buttons, edit attach input).
14. **Version and pin:** bump `package.json` (2.9.3 → next), then `NODE_ENV=production grunt pin:chatroom`, which
    updates `chelonia.json` and creates `contracts/chatroom/<ver>/`. Confirm the version number with the user first.

## Verification

Cheap checks after each phase: `npx eslint <files>`, `./node_modules/.bin/pug-lint-vue <files>`, and `npm run typecheck`
(note: it doesn't check `.vue` files). No unit test for `shared/attachments.ts`, to keep the codebase lean; the
contract logic is covered by the Cypress tests in item 13.

Manual check (`grunt dev`, two users, ask first):
- Run through the spec's §2.5 and §3.7 criteria: gallery vs download cards, cached video/audio previews vs file
  cards, no video/audio requests in the network tab, attach and paste, staged removal plus Cancel, Save visible to
  the other user and in pinned messages.
- Go offline before Save to trigger the upload-failure toast. Check that the draft is untouched.

Longer runs (`grunt test:unit`, Cypress for `group-chat-message.spec.js`, the production pin) are asked for first,
per the "keep verification runs short" preference. `grunt` may leave `chel` running on ports 8000/8888, so check
before re-running.

Nothing is committed without the user asking.
