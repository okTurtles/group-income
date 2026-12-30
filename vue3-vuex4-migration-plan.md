# Plan: Vue 2.6 → Vue 3, vue-router 4, Vuex 4

- **Spec:** `.claude/vue3-migration/vue3-vuex4-migration.md` (what and why). This file is the how.
- **Line references:** `.claude/vue3-migration/v2-v3-differences.md` (local, gitignored): every Vue 2 → 3 difference, whether we use it, where, and which step fixes it.
- **Written:** 2026-12-22, against `d3a586653`. Line numbers will drift, so re-run the search before each step.

## How to read this

- One PR. Each step is at least one commit; suggested split points are marked **(a)**, **(b)**…
- **🔇 Silent** = no build error and no compat warning. These are the ones to check by hand.
- **Exit** = what must be true before moving on.
- Cheap checks on every step: `npm run eslint`, `npm run typecheck`, a dev build. `grunt test:unit` only where a step lists it.
- **Cypress is run manually by the developer**, whenever they choose. Where a step lists Cypress specs, they are a suggestion for what to run, not something Claude runs or a condition for moving on.

## Overview

| Step | What | Runs on | Size | Cypress |
|---|---|---|---|---|
| 0 | Baseline numbers | Vue 2.6 | S | full |
| 1 | Templates that work on both versions, `App.vue`, runtime-only build | Vue 2.6 | L | full |
| 2 | Replace Vue-2-only plugins, delete unused components | Vue 2.6 | M | – |
| 3 | Explicit global registration | Vue 2.6 | S | – |
| 3b | Vue 2.7, then Vuelidate 2 | Vue 2.7 | L | forms |
| 4 | **Switch to Vue 3 + compat, router 4, Vuex 4** | compat | XL | full |
| 5 | Lifecycle, `emits`, `$listeners`, `.native` | compat | L | full |
| 6 | `v-model`, `.sync` | compat | S | – |
| 7 | `Vue.set`/`delete`, array watchers | compat | M | chat, payments |
| 8 | Render functions, async and functional components | compat | M | – |
| 9 | Directive hooks | compat | S | – |
| 10 | *(moved to 3b)* | | | |
| 11 | Router cleanup | compat | S | login, join |
| 12 | Transitions, attributes | compat | M | – |
| 13 | Emoji picker, Vuex types | compat | S | – |
| 14 | Remove compat | Vue 3 | M | full |
| 15–16 | Optional: TypeScript in `.vue` files | Vue 3 | L | – |

## Target versions

Exact pins. `.npmrc` has `min-release-age=14`, so take the newest version that is at least 14 days old on the day.

| Package | Version seen 2026-12-22 | Note |
|---|---|---|
| `vue`, `@vue/compat`, `@vue/compiler-sfc` | 3.5.47 | All three must match |
| `vue-router` | **4.6.5** | npm `latest` is now v5. A plain `npm i vue-router` installs the wrong major |
| `vuex` | 4.1.0 | |
| `@vuelidate/core` / `validators` | 2.0.3 / 2.0.4 | Last published in 2023. Works on Vue 2.7 and 3 |
| `vue3-touch-events` | 5.0.15 | |
| `vue` (step 3b only) | 2.7.16 | With `vue-template-compiler` 2.7.16 |

---

## Step 0: Baseline

1. Create `.claude/vue3-migration/PROGRESS.md`.
2. Record: production build size (total JS and `main.js`, raw and gzip), `grunt test:unit` result, full Cypress result.

**Exit:** numbers written down. Later failures can be compared against them.

## Step 1: Templates that work on both versions

**(a) Slots.** Change the old `slot='x'` syntax to `template(#x)` (61 matches). `Tooltip.vue` measured the old slot's vnode (`$slots.tooltip[0].elm`), which the new syntax breaks 🔇: measure the element instead. `ChatMain.vue` also has `:slot='"before"'` and `:slot='"after"'`, which Vue 3 **rejects at build time**.

**(b) Things that break in Vue 3, fixable today:**

| File | Problem in Vue 3 | Fix |
|---|---|---|
| `MessageActions.vue:55`, `PinnedMessages.vue:18` | Build error: key placement in `template(v-for)` | Move `v-for` and the key to the child element |
| 🔇 `Slider.vue:4`, `PollToVote.vue:23` | A plain `template` with no directive renders as an invisible native element. **Poll vote buttons disappear** | Remove the wrapper |
| `MessageReactions.vue:3-9` | `v-if` now runs before `v-for` on the same element, so `list` is undefined | Filter in a computed value |
| `SingleBar.vue` | Filters are removed | Use a method |

**(c) Root component.** Move the `#app` template from `frontend/index.html` and the `new Vue({…})` options from `main.ts` into a new `frontend/App.vue`.
- `main.ts` then mounts with `render: h => h(App)`.
- `App.vue` renders the `id='app'` root itself, with its `data-test`, `data-ready`, `data-logged-in` and `data-sync` attributes. Cypress and `TransitionExpand.vue` CSS depend on them.
- Rename the container in `index.html` (for example `app-mount`). Vue 2 replaces the container but Vue 3 keeps it, so keeping `#app` on both would give two elements with the same id. Give it `display: contents` so the extra wrapper doesn't affect the layout.

**(d) Runtime-only Vue.** Remove the `compile` prop from `i18n.js` and the example in `translations.ts`. Point the Gruntfile alias (`:259`) at `vue.runtime.esm.js`. **Must come after (c)**: today the browser compiles the `#app` template, so doing this first gives a blank page. Record the size saved.

**(e) Transition CSS.** Next to every `-enter` class add `-enter-from`, in `_transitions.scss`, `TransitionExpand.vue:82` and the `slide-list` styles of `GroupMembersAllModal`, `ChatMembersAllModal` and `NewDirectMessageModal`.

**Exit:** no visual change on Vue 2. Check by hand: poll voting, reactions, pinned messages, sliders, payment tables, modals, banner. Full Cypress.

## Step 2: Replace Vue-2-only plugins, delete unused components

1. **Click outside:** small directive in `frontend/views/utils/` replacing `vue-clickaway` (6 files). Keep its guard that ignores the click that opened the menu, otherwise menus close as they open.
2. **Idle:** small tracker replacing `idle-vue`, writing `state.isAppIdle` (was `state.idleVue.isIdle`). Keep the start point (`main.ts:310`, after login) and the 2 minutes.
3. **Delete:** `MessageActionsMobile`, `GroupsShortcut`, `LinkPreview`, `MainHeader`, `CypressBypassUI`. Re-check they are unused first. Keep `DeleteGroup`: it's unused, but its comment says it's kept for future use. Then the leftovers listed in the spec.
4. **Remove packages:** `portal-vue`, `vue-slider-component` (and its Gruntfile aliases `:302`, `:335`), `vue-clickaway`, `idle-vue`.

**Exit:** menus, tooltips, voice recorder close and idle notification sound work.

## Step 3: Explicit global registration

Each module that registers on the global `Vue` when imported exports an install function instead. `main.ts` calls them all in one place.

Files: `i18n.js`, `vError.ts`, `vFocus.js`, `vSafeHtml.js`, `vStyle.js`, `allowedUrls.ts`, `init-vue-plugins.js`, `lazyLoadedView.ts`, `router.ts`.

`Vue.use(Vuex)` stays in `state.ts`: the store is created on import, and Vuex 3 has to be installed before that. Step 4 replaces it with `app.use(store)`.

Contracts aren't affected: `common.js` no longer reaches any of these files.

**Exit:** no behaviour change. `Vue.use`, `Vue.directive` and `Vue.component` are only called from `main.ts` or install functions, except `Vue.use(Vuex)`.

## Step 3b: Vue 2.7, then Vuelidate 2

**Why here:** Vuelidate 0.7 **crashes under `@vue/compat`** (tested), so it can't wait until after the switch. Vuelidate 2 needs `setup()`, which Vue 2.7 has and 2.6 doesn't. Doing it on 2.7 means form problems and Vue 3 problems don't land in the same commit.

**(a) Vue 2.7.16.** Bump `vue` and `vue-template-compiler`. All 236 components' templates and scripts compile with it, and the main user flow behaves the same as on 2.6 (both tested).
*If 2.7 causes trouble, skip (a) and do (b) inside Step 4.*

**(b) Vuelidate 2** (24 components, ~120 `$v` uses):

1. Shared helper `frontend/views/utils/setupValidation.ts`. `$v` becomes `v$` everywhere, the name Vuelidate 2's docs use.
2. Each form component gets its own `setup: setupValidation`. **It can't go in the mixin**: Vue 3 ignores `setup()` in mixins, and it would only break at Step 4.
3. Pass `{ $scope: false }`. By default a parent form also becomes invalid when a child form is, which 0.7 doesn't do (`IncomeDetails` contains two child forms).
4. Port `vError.ts` and `validationsDebouncedMixins.ts`. The failed rule's name (our message text) is now in `$errors[0].$validator`, not `$params`.

| Rule | Where | Change |
|---|---|---|
| 🔇 Async rule | `SignupForm` username check | Wrap in `helpers.withAsync`. Without it, **a taken username passes validation** |
| 🔇 `sameAs('password')` | `SignupForm:179`, `PasswordModal:101` | Now compares with the literal text "password", so **signup is always blocked**. Use `(v, form) => v === form.password` |
| `$each` | `NonMonetaryPledges`, `PaymentMethods` | One nested entry per row (`v$.form.methods[index]`). `helpers.forEach` has one error state for the whole list, so a new row would show an error right away |
| `steps` groups | `GroupCreationModal` | `$validationGroups` (also in `Mincome`, `DistributionDate`). A plain `steps` key would recurse forever in v2 |
| 🔇 Pending async rule | `SignupForm`, `vError.ts` | While the username is being checked, v2 says valid (submit enabled) and `$error`. Check `$pending` too |
| 🔇 Async rules run again on `$touch` / `$reset` | `SignupForm` | Reuse the result while the username is the same |
| 🔇 `$v` prop | `PasswordForm`, group creation steps | Vue 3 ignores props starting with `$`. The prop is now `v$` |

**Exit:** every form shows the same messages and blocks submit the same way. Check by hand: signup with a taken username and with mismatched passwords, password change, group creation, income details with pledges and payment methods. Cypress: signup-and-login, group-contributions, group-settings, group-proposals.

---

## Step 4: Switch to Vue 3

The large one. These have to land together, but can be separate commits if you accept that the app doesn't run in between.

**(a) Build**
- `vue-plugin.js`: rewrite on `@vue/compiler-sfc` with Pug, scoped SCSS, path aliases and the cache. Set `isCustomElement` from `VIDEOJS_ELEMENTS` (moved to `frontend/views/utils/videojs-custom-elements-list.js`) and `compatConfig: { MODE: 2 }`. Add a component's styles when its first instance is created, like today: adding them on import would put child styles before parent styles.
- Minify scoped CSS with esbuild in production only.
- `vue-inline-svg-plugin.js`: compile with the Vue 3 template compiler.
- `scripts/esbuild-plugins/utils.js`: `extractStyleBlocks` also uses `vue-template-compiler`.
- Gruntfile `vue` alias → `@vue/compat` runtime build. Types: `declare module 'vue'` for compat.
- Remove `vue-template-compiler`, `vue-template-es2015-compiler`, `@vue/component-compiler`. `vuex` 4 has to be installed here too, because 3 only accepts Vue 2.
- Pin `postcss` to 8.5.15: stylelint 13 crashes with the newer version that Vue's compiler brings in.
- 🔇 **Scoped styles and slots:** a component's scoped styles no longer reach the content passed into its slots. Use `:slotted()` where they should (7 components). `::v-deep x` → `:deep(x)`.
- Run a fresh `npm ci` after changing the Vue version. Vuelidate 2 picks its Vue 2.7 or Vue 3 build in an install script (`vue-demi`), so an old `node_modules` keeps the wrong one.

**(b) App start:** `createApp(App)`, the install functions from Step 3, `errorHandler`, `globalProperties`. `app.use(store)` replaces `Vue.use(Vuex)`. Also adapt how `i18n` reads its text: compat passes `context.children` and `context.data` in a different shape, so every `i18n` would throw. The full rewrite stays in Step 8.

**(c) Router**
- `createRouter`, `createWebHistory('/app')`. `misc.ts:3,13` needs named imports.
- Catch-alls: `*` → `/:pathMatch(.*)`; `/user-settings/*` → `/user-settings/:pathMatch(.*)`. **No trailing `*` on either**: with it the value is an array, and `UserSettings.vue:49-81` calls `.split('/')`.
- 🔇 **Invite links, `Join.vue:105`:** `$route.hash` is now already decoded, so decoding it again corrupts it. A `+` in the secret becomes a space, and a group name with `&` is cut off (both tested). **Some invite links would stop working.** Parse `window.location.hash` instead.
- 🔇 `router.history.current` and `router.options.base` are now `undefined`. Use `currentRoute.value`, and set `options.base` on the router ourselves, because the service worker's `controller/router` has the same field.
- 🔇 `push({ path })` ignores a `?query` or `#hash` inside `path` (tested). Pass a string instead: login redirects, returning to the page after a refresh, notification clicks, links to `/dashboard#proposals`.
- 🔇 A route object's `hash` is encoded again, which would break invite links inside chat messages. Also pass a string.
- 🔇 `active-class`: `/group-chat` is no longer active on `/group-chat/<id>`. `ListItem` works it out itself.
- 🔇 `ListItem`: a click on a `router-link` would emit `click` twice, so the mobile chat sidebar would close and reopen.
- Navigation is always asynchronous: wait for `router.isReady()` before mounting.
- `test/cypress/support/commands.js` also uses `history.current`.
- `scrollBehavior` returns `{ left, top }`.
- `lazyPage()` (`lazyLoadedView.ts`): return a component that wraps `defineAsyncComponent()`. Router 4 renders pages with compat off, so today's functional wrapper throws `h is not a function` (tested).

**(d) Store:** `createStore`; `Vue.observable` → `reactive` (`state.ts:107`).

**(e) 🔇 Saving and sending state.** Vue 3 state is wrapped in proxies, and the browser refuses to copy a proxy (`DataCloneError`, tested). Compat doesn't warn. Unwrap at the boundary:
- `state/vuex/save` (`state.ts:350-365`), unencrypted path. The encrypted path uses `JSON.stringify`, so it's fine.
- The event relays in `service-worker.ts:355-368`.
- Already safe: `swRpc` (its serializer makes plain copies) and chat drafts (built from plain values).

**(f) Directives:** `vnode.context` → `binding.instance` in `vError.ts` and `Tooltip.vue`; also `Badge.vue:4` (`$slots.default[0].text`). 🔇 `Tooltip`'s `anchorToTrigger` also has to remove its element itself, otherwise tooltips moved into their trigger never close (tested).

**(g) Touch:** `vue3-touch-events`, with `swipeTolerance: 30`. 🔇 Its default is 100px against 30px today, so swipes would feel much harder. 🔇 `touchhold` is now `hold`. 🔇 It also reports a left swipe while scrolling with a slight sideways drift, so `MessageBase` has to check the vertical distance itself (both tested).

**Exit:** app boots; styles of the components changed in (a) look the same as on Vue 2.7 (checklist in `PROGRESS.md`); `grunt test:unit` passes; full Cypress run, with each failure assigned to a later step. By hand: login, refresh while logged in, logout, two tabs, an invite link whose secret contains `+`, chat with attachments, a **production** build with a `:has()` style. Clear the dev service worker cache first. Record the compat warning count.

---

## Steps 5–13: Clear compat, one category at a time

Compat has a switch per feature. **When a step finishes a category, turn its switches off.** That is what exposes the silent differences, because compat hides them while the switch is on.

### Step 5: Lifecycle and events
- `beforeDestroy` → `beforeUnmount` (42), `destroyed` → `unmounted` (4).
- 🔇 **Add `emits` to every component that emits.** Without it, an event with a native name (`click`, `input`, `change`, `submit`, `close`…) fires the parent's handler **twice** in Vue 3 but once in compat (tested). List in the differences file.
- `Message`, `MessagePoll`, `MessageNotification`, `MessageInteractive` already have `emits` (done after Step 4). They pass `$props` to `MessageBase`, and compat mixes undeclared listeners into the props once a component re-renders, so reactions were sent twice.
- `$listeners` → `$attrs`. `ButtonSubmit`, `UsersSelector`, `ProposalTemplate` and `Contribution` `await` the parent's handler, so declare it as a prop or read `$attrs.onClick`. `ButtonSubmit` also needs `inheritAttrs: false`, or one click **submits twice**.
- Remove `.native` (`NotificationCard.vue:26`).
- The switches live in `configureCompat()` in `main.ts`, and in `compatConfig` in `Gruntfile.js` for the ones that start with `COMPILER_`. Add to them in the next steps.

*Switches off:* `OPTIONS_BEFORE_DESTROY`, `OPTIONS_DESTROYED`, `INSTANCE_LISTENERS`, `COMPILER_V_ON_NATIVE`
**Exit:** by hand, send a payment, submit a proposal and create a group; each action happens once. Full Cypress.

### Step 6: v-model and .sync
- `modelValue` / `update:modelValue`: `Search`, `CopyableInput`. `Slider`, `SliderContinuous` and `VotingRulesInput` use `input` by hand, so check their parents.
- `.sync` → `v-model:prop` (8 uses: proposals and `Payments.vue:98,124`).

*Switches off:* `COMPONENT_V_MODEL`, `COMPILER_V_BIND_SYNC`

### Step 7: Reactivity
- `Vue.set`/`Vue.delete` → plain assignment and `delete` (45), then remove leftover `import Vue`.
- 🔇 Array watchers no longer fire on `push`/`splice` without `deep: true` (tested; compat hides it). Checked: the only array watcher is `form.filter` in `AppLogs.vue`, and its checkboxes assign a new array.
- 🔇 `===` between a stored object and its original is now `false`: `ChatMain.vue`, `AppLogs.vue`, `bannerSlots.ts`, `SendArea.vue`. `includes` and `indexOf` still work.
- Refs inside `v-for` still give an array in Vue 3.5, so nothing to change.
- Components stored in `data()` need `markRaw`, or Vue makes them reactive and warns: `RecordPaymentsList`, `ButtonDropdownMenu`, `DesignSystem`.
- 🔇 Mixin `data` is merged shallowly. Checked: the only shared key is `config` in `GroupCreationModal`, whose `steps` replaces the mixin's empty one either way.

*Switches off:* `GLOBAL_SET`, `GLOBAL_DELETE`, `INSTANCE_SET`, `INSTANCE_DELETE`, `GLOBAL_OBSERVABLE`, `WATCH_ARRAY`, `OPTIONS_DATA_MERGE`
**Exit:** by hand, failed message and retry, edit, delete, reactions, switching chatrooms. Cypress: group-chat specs, group-paying.

### Step 8: Render functions, async and functional components
- `i18n` as a Vue 3 function, keeping the sanitizer and `rel="noopener noreferrer"`.
- `RenderMessageWithMarkdown.ts` → `h()`. `TransitionExpand` → a normal component with a template.
- Remove `vStyle.js`. `AppStyles.vue`, its only user, renders the tag with `component(is='style')`.
- `lazyLoadedView.ts` → `defineAsyncComponent`, keeping the loading and error views.
- `Modal.vue:202` calls `$children[0].close()` through the async wrapper → `this.unloadModal()`, which is what `close()` ends up calling. `ProposalVoteOptions.vue:87` uses `$parent.$refs`, which still works in Vue 3, so it stays.
- `$scopedSlots` → `$slots` (8).

*Switches off:* `COMPONENT_FUNCTIONAL`, `COMPONENT_ASYNC`, `INSTANCE_CHILDREN`, `INSTANCE_SCOPED_SLOTS`. Leave `RENDER_FUNCTION` on until Step 13.

### Step 9: Directives
- `bind` → `beforeMount`, `inserted` → `mounted`, `update` → `updated`, `unbind` → `unmounted`: `vError`, `vFocus`, `vSafeHtml`, `vClickAway.ts`, `Tooltip`, `GroupJoinModal`, `Contribution`.

*Switch off:* `CUSTOM_DIR`

### Step 10: Vuelidate
Moved to Step 3b and done there. The number is kept so the steps still match the spec.

### Step 11: Router cleanup
- A cancelled or repeated `push` now **resolves** with a failure instead of rejecting (tested), so `logExceptNavigationDuplicated` and `ignoreWhenNavigationCancelled` never run. Remove or rework them.
- `GroupJoinModal.vue:92` calls `history.pushState(null, …)`, which drops the state router 4 keeps there. Use `router.replace`.
- Check active link styles: the query string no longer counts.

**Exit:** login redirect (`?next=`), back button, invite links.

### Step 12: Transitions and attributes
- `MessagePoll`, `MessageNotification`, `MessageInteractive` have `inheritAttrs: false`, so the `removed` class from `ChatMain` stops reaching them once `INSTANCE_ATTRS_CLASS_STYLE` is off. Pass it on with `:class='$attrs.class'`.
- `DesignSystem.vue`: 6 `tr` directly inside another `tr`. Vue 2 corrected them, Vue 3 keeps them, so the forms table is laid out wider.
- Remove the old `-enter` classes. 🔇 Compat never warns about these, so check each animation by eye. All `transition-group`s already set `tag`.
- 🔇 `false` no longer removes an attribute: `data-loading` becomes `"false"`. Pass `undefined` (`ButtonSubmit:7`, `PreviewImageArea:49`, `SendArea:174`). `BannerGeneral` is done (after Step 4): compat doesn't cover elements directly inside a `transition`. `group-chat-message.spec.js:101` asserts it is absent. App CSS uses `="true"`, so styles are fine.
- `v-bind='obj'` after explicit attributes now wins over them. 10 components to check, listed in the differences file.
- `i18n.js`: remove `I18n.compatConfig` once `INSTANCE_ATTRS_CLASS_STYLE` is off.

*Switches off:* `TRANSITION_CLASSES`, `TRANSITION_GROUP_ROOT`, `ATTR_FALSE_VALUE`, `ATTR_ENUMERATED_COERCION`, `INSTANCE_ATTRS_CLASS_STYLE`, `COMPILER_V_BIND_OBJECT_ORDER`

### Step 13: Emoji picker and Vuex types
- `emoji-mart-vue-fast`: use its `/src` entry. Until then, the picker has no search box: compat doesn't render the default content of its search slot. The current one works under compat but **crashes on real Vue 3** (tested).
- Type `$store`. Keep the vuex `paths` workaround in `tsconfig.json`: Vuex 4.1 still needs it.

*Switch off:* `RENDER_FUNCTION`
**Exit:** no compat warnings left while using the whole app.

## Step 14: Remove compat

1. Set `MODE: 3` globally first and run everything. This is the real test; removing the package afterwards should change nothing.
2. Remove `@vue/compat`, `frontend/vue-compat.d.ts`, the `configureCompat()` call in `main.ts` and `compatConfig` in `Gruntfile.js`; alias `vue` to `vue.runtime.esm-bundler.js` (its `__VUE_*__` build flags are already set). Drop the `BUILD` define (`Gruntfile.js:692`) if nothing uses it.
3. ESLint → the plugin's Vue 3 rules. Check `pug-lint-vue` still works.
4. Update `AGENTS.md`, `Style-Guide.md`, `Information-Flow.md` (it still shows `Vue.set`), `Getting-Started-frontend.md`, and the comments about Vue in `common.js` and `periodicNotifications.ts`.
5. Record final size and test results against Step 0, and fill in the PM numbers in the spec.
6. Remove `app.config.warnHandler` from `main.ts`. It only keeps the many compat warnings from freezing the page in development.

**Exit:** the spec's "Done when" list. `grunt ci-test:unit` and `grunt ci-test:cypress` pass. Production build checked by hand.

## Steps 15–17: TypeScript and `<script setup>` in `.vue` files

### Step 15: Support `lang='ts'`
- `vue-plugin.js`: compile `<script lang='ts'>` blocks. Before this step, it passed every script to esbuild as plain JS.
- ESLint: use the TypeScript parser for these blocks.
- Add `vue-tsc` to `npm run typecheck`, because `tsc` can't read `.vue` files. Script blocks only, not Pug templates. It needs its own config (`tsconfig.vue.json`) with `checkJs` off, otherwise it reports about 700 errors in the components that are still JavaScript.
- Convert `BannerGeneral.vue` to prove it works, and add a short section to the style guide.

**Exit:** `npm run typecheck` checks the converted component, and the rest of the build output doesn't change.

**Later, not in this PR:** turn on `noImplicitThis` in `tsconfig.json`, ideally after Pinia. Without it, `this` is `any` inside components. `frontend/vuex.d.ts` (Step 13) then gives `this.$store` its type.
  This is the biggest part: it reports 160 errors in 15 existing `.ts` files (checked 2026-12-30), mostly mixins, `stepAssistant.ts` and `pointerEventsMixins.ts`. Wrapping the mixins in `defineComponent()` should fix many of them.

### Step 16 (optional): Restore the types removed from `.vue` files
- The Flow → TypeScript migration (`2f491ac27`) removed them. That commit's diff still has all of them.
- Most of the changes (186 files) are the `export default ({ ... }: Object)` cast, which says nothing about types. Nothing to restore there.
- 11 files lost real annotations (`BannerGeneral` is done in Step 15), mostly method parameters and return types: `AppLogs`, `ChatMain`, `NotificationList`, `ChatMembersAllModal`, `UsersSelector`, `Background`, `BannerGeneral`, `DynamicScroller`, `UserSettingsMain`, `GlobalDashboard`, `GroupChat`. Convert these to `lang='ts'` with `defineComponent()`.
- Finish the `TODO` about the banner types from `bannerSlots`.
- Limits: values from `mapState`/`mapGetters` stay `any` until Pinia, and types from mixins are less precise.

**Exit:** those components pass `vue-tsc`, and the app behaves the same.

### Step 17: Support `<script setup>`
Doesn't depend on Step 16. The Options API components stay as they are; this only makes `<script setup>` possible for new ones.
- `vue-plugin.js`: compile `<script setup>` with `compileScript()` from `@vue/compiler-sfc`, and pass the variables it finds to `compileTemplate()`. Today the plugin only reads the normal `<script>`, so a `<script setup>` block is dropped **without a build error**. Support `lang='ts'` here too. Normal `<script>` blocks keep going through the current code.
- ESLint: `no-unused-vars` reports everything that only the template uses (imported components, functions, refs), because ESLint can't read our Pug templates (tested). Find a fix that keeps the rule on for the other components.
- Convert `SettingsMenuTile.vue` to `<script setup lang='ts'>`:
  - Keep `const ephemeral = reactive({ expanded: false })`, so the template doesn't change and the `data()` rule carries over.
  - `defineExpose({ toggleExpanded })`: `UserSettingsTabMenuItem.vue` calls it through a ref, and `<script setup>` components are closed by default.
- Style guide: a short section on `<script setup>`, including how the `form` / `config` / `ephemeral` rule applies.

*By hand:* User settings and Group settings: open and close the tiles, the scroll when one opens, the disabled and danger tiles, and chat notification settings (they open the tiles through the ref).

**Exit:** the settings pages behave the same, and the build output of the other components doesn't change.

---

## Biggest risks

1. **Step 4 is still big.** Moving Vuelidate and `App.vue` out makes it smaller, but build, router and store have to switch together.
2. **Silent changes.** They pass the build and often the tests. The by-hand lists above exist for them.
3. **The new Vue build plugin** replaces a library with our own code. Compare a few components' output, and time a rebuild in `grunt dev`.
4. **Vuelidate 2 hasn't had a release since 2023.** Fine for this migration, worth remembering later.

## What has and hasn't been tested

- **Tested in isolation:** compiling all 236 components' templates with the Vue 3 compiler, and everything marked "tested" above (small scripts in a simulated browser).
- **Not tested:** the app itself on Vue 3. Step 1's changes have been built and unit tested on Vue 2.6 only.
