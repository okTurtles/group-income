# Spec: Migrate from Vue 2.6 to Vue 3 and Vuex 3 to Vuex 4

- **Slug:** `vue3-vuex4-migration`
- **Branch:** `sebin/task/pk-#7-migrate-to-vue3` (already checked out)
- **Series:** project modernization. Previous step: Flow → TypeScript (merged, #3168). This step: Vue 3 + Vuex 4. Next step: Vuex → Pinia.
- **Status:** Draft, 2026-12-21. Updated 2026-12-22 after planning.
- **Plan:** `vue3-vuex4-migration-plan.md`

## Summary

Move the frontend from Vue 2.6.14, vue-router 3.5 and Vuex 3.6 to Vue 3, vue-router 4 and Vuex 4. The app must keep working the same for users. It must also keep working with contracts that are already pinned.

The work is split into small steps. Each step is one commit and leaves the app building and usable. The approach:

1. Make changes that work on both Vue 2 and Vue 3 while the app still runs on Vue 2.
2. Switch the runtime to Vue 3 using the migration build (`@vue/compat`).
3. Clear the compat warnings one category at a time.
4. Remove the migration build.

Vuex 4 is the target, not Pinia. Its API is almost the same as Vuex 3, so store logic is not rewritten here. The goal is to finish with a clean Vue 3 store, so the Pinia step only has to change the store layer.

## Goals

- Run on Vue 3 (latest 3.x), vue-router 4 and Vuex 4, with no `@vue/compat` left at the end.
- Keep current behaviour. Unit tests and the Cypress suite pass after every step, or any failure is listed and explained in the step.
- Keep the Options API and Pug templates as they are. No large move to `<script setup>` or the Composition API.
- Replace or remove dependencies that only work with Vue 2.
- Keep the AGENTS.md rules: `data()` keeps the `form` / `config` / `ephemeral` layout, i18n stays as it is, SBP domains don't change, and WCAG 2.0 AA is kept.
- Leave the store ready for Pinia: no Vue 2 reactivity calls, typed `$store`, and modules that are easy to separate.

## Non-goals

- Moving to Pinia. That is the next task.
- Replacing esbuild or Grunt (for example, moving to Vite).
- Rewriting components in the Composition API, or typechecking SFC script blocks.
- Visual redesigns, or replacing the emoji picker (#2334 is planned after this migration).
- Changing contract code under `frontend/model/contracts/` or `contracts/`. Contracts don't import Vue. If a step finds one that does, it stops and flags it (see `docs/src/Calls-From-Contracts.md`).

## Current state (inventory)

Numbers come from a grep of `frontend/` on 2026-12-21. They are approximate.

| Area | Where / how much |
|---|---|
| SFC build | `scripts/esbuild-plugins/vue-plugin.js` uses `@vue/component-compiler` (Vue 2 only). It also minifies scoped CSS with clean-css v4 in production, which is the known `:has()` bug. |
| SVG components | `vue-inline-svg-plugin.js` uses `vue-template-compiler` and `vue-template-es2015-compiler` (37 imports) |
| Vue alias | Gruntfile aliases `vue` to `vue.esm.js`, the full build that includes the template compiler. Two things need it: the root `#app` template in `frontend/index.html`, which is compiled in the browser, and the unused `compile` prop of `i18n.js` (see "Bundle-size improvement"). |
| Global API | `new Vue` (main.ts), `Vue.use` ×5, `Vue.component` ×3, `Vue.directive` ×5, `Vue.prototype` ×3, `Vue.config` ×2, `Vue.observable` ×1, `Vue.nextTick` ×1, `Vue.set`/`Vue.delete` ×48 in 12 files (mostly the chatroom Vuex module, identity, ChatMain) |
| Registration at import time | `i18n.js`, `vError.ts`, `vFocus.js`, `vSafeHtml.js`, `vStyle.js`, `allowedUrls.ts`, `init-vue-plugins.js` and `lazyLoadedView.ts` all register on the global `Vue` when imported |
| Templates | `slot='…'` ×63 (35 files), `.sync` ×8, `.native` ×2, `$listeners` ×16 (12 files, some `await this.$listeners.x()`), `$scopedSlots` ×8, `$children` ×1, `$parent` ×1, one filter (`SingleBar.vue`), component `v-model` using `value`/`input` (Search, CopyableInput; Slider emits `input` by hand) |
| Lifecycle | `beforeDestroy` ×42, `destroyed` ×4 |
| Render functions / functional components | `i18n` (functional; unused runtime-compile branch), `TransitionExpand.vue` (functional), `lazyPage` (functional wrapper), `RenderMessageWithMarkdown.ts`, `vStyle.js`, plus generated SVG render functions |
| Directives | `vError.ts` and `Tooltip.vue` use `vnode.context`. The Vue 2 hook names `inserted`/`update`/`unbind` are used in several places. |
| Transitions | `_transitions.scss` and `TransitionExpand.vue` use the Vue 2 class names `-enter` and `-leave`; `transition-group` ×7 |
| Router | `new Router` with `mode`/`base`, catch-all `'*'`, `next()` guards, `router.currentRoute` ×3, `list-item(tag='router-link')` |
| Vuex | `Vue.use(Vuex)`, `new Vuex.Store`, 3 modules, `store.watch`/`subscribe`/`replaceState`, `mapGetters` ×214, `mapState` ×80, `mapMutations` ×18, `$store` ×49. `tsconfig.json` has a `paths` workaround for the vuex 3 types. |
| Plugins / dependencies | `vuelidate` 0.7 (24 files with `validationMixin`, ~108 `$v.` uses, plus `v-error`), `vue-clickaway` (6 files), `vue2-touch-events` (1 file), `idle-vue` (fills `state.idleVue`), `portal-vue` (not registered; only the unused `MessageActionsMobile.vue` renders `portal`), `vue-slider-component` (only an SCSS alias, which looks unused), `emoji-mart-vue-fast` 15 (says it supports Vue 3 through its `/src` entry) |
| Custom elements | Video.js elements are ignored through `Vue.config.ignoredElements`. A TODO says to move this to `isCustomElement` in the build. |
| Lint | `plugin:vue/essential` (Vue 2 rules), `pug-lint-vue` |

## Requirements

### Functional
- Every route, modal, chat feature, payment flow, proposal flow and setting works the same as on `master`.
- Translated strings, including the ones with links and markup, render the same and stay sanitized.
- Form validation messages (`v-error`) look the same and have the same `data-test` hooks, because Cypress depends on them.
- The idle state, the touch gestures (`touchhold`, `swipe.left`), the click-outside menus, and the mobile message actions overlay keep working.
- Login/logout state replacement (`state/vuex/reset` and `replace`) and the `state/vuex/*` SBP selectors keep the same interface.

### Non-functional
- Each step is one reviewable commit, and the app builds and runs after it.
- No new runtime CDN requests. Production bundle size should not grow much; record it before and after.
- Fix the scoped-CSS minification bug that clean-css causes in production (see "Fixed: production-only `:has()` bug").
- Fresh `npm ci` must work: dependency versions are pinned exactly, matching the current `package.json` style.

## Migration steps (one commit each)

The step order matters. Steps 1–3b run on Vue 2. Step 4 switches the runtime. Steps 5–13 run under compat, and each one clears one group of warnings. Step 14 removes compat.

### Step 0: Baseline
- Record the current build output size, unit test results and Cypress results on this branch. Write them down in a gitignored tracking file under `.claude/` (with a progress log, like the TS migration).
- Run a compat-warning inventory script/checklist to count each category later.
- No changes to the app.

### Step 1: Template syntax that works on both versions (still Vue 2)
- Change every `slot='x'` to `v-slot`/`#x` syntax.
- Remove the one filter (`SingleBar.vue`) and use a method or computed value.
- Write transition CSS with both the old and new class names (`-enter` + `-enter-from`, `-leave` + `-leave-from`) so animations work on both versions.
- Use `$slots` instead of `$scopedSlots` where Vue 2.6 gives the same result.
- Move the root `#app` template from `frontend/index.html` into a new `App.vue`, so it is compiled at build time. This has to come before the runtime-only build below, or the page is blank.
- Fix the templates that Vue 3 rejects or renders differently (listed in the plan).
- Remove the unused `compile` prop of the `i18n` component and its handler in `i18n.js`, and update the example in `frontend/common/translations.ts`. Point the `vue` alias in the Gruntfile at `vue.runtime.esm.js`. Record the bundle size before and after (see "Bundle-size improvement"). This change could also ship to `master` on its own.
- Done when: the app behaves the same on Vue 2 and lint passes.

### Step 2: Replace plugins that only work on Vue 2 (still Vue 2)
- Replace `vue-clickaway` with a small click-outside directive in `frontend/views/utils/` that works on both versions.
- Replace `idle-vue` with a small in-house idle tracker. It writes the same `state.idleVue.isIdle` so `Background.vue` doesn't change.
- Touch events are not changed here. `vue2-touch-events` is replaced by `vue3-touch-events` in Step 4 (see open question 2).
- Remove dependencies that aren't used (`portal-vue`, and `vue-slider-component` plus its Gruntfile aliases, after checking they are really unused).
- Delete `.vue` components that nothing uses, so they don't have to be ported. Found on 2026-12-21 (no other file imports them, and nothing refers to them by name):
  - `frontend/views/containers/chatroom/MessageActionsMobile.vue`: the old mobile message-actions menu (#2476). Its `portal` setup was disabled in #2841, and mobile long-press now goes through `MessageBase.vue`.
  - `frontend/views/containers/chatroom/GroupsShortcut.vue`
  - `frontend/views/containers/chatroom/LinkPreview.vue`
  - `frontend/views/containers/chatroom/MainHeader.vue`
  - `frontend/views/containers/group-settings/DeleteGroup.vue`
  - `frontend/views/containers/navigation/CypressBypassUI.vue`
- None of them is the only user of another component, so deleting them leaves no new unused components. Re-run the check before deleting, in case something changed on `master`.
- Clean up leftovers: the commented `portal-target` block in `ChatMain.vue`, the commented PortalVue lines in `init-vue-plugins.js`, the commented `cypress-bypass-ui` lines in `frontend/index.html`, and the `LinkPreview.vue` entry in `scripts/validate-anchors.js`. Check whether strings that only these components used should be removed from the `strings/` files.
- If the iOS `position: fixed` problem (#2476) comes back in a future feature, Vue 3's `<Teleport>` replaces `portal-vue`.
- Done when: menus, tooltips, the voice recorder close, idle sounds and mobile gestures all work.

### Step 3: Make global registrations explicit (still Vue 2)
- Change the modules that register on the global `Vue` when imported (i18n, directives, `v-style`, prototype helpers, lazy components, plugin init) so each one exports an install function, called once from `main.ts`.
- Behaviour stays the same. This only makes the switch to `createApp` in Step 4 one edit in one place.

### Step 3b: Vue 2.7 and Vuelidate 2 (still Vue 2)
- Vuelidate 0.7 crashes under `@vue/compat` (tested 2026-12-22), so it has to be replaced before the switch.
- Upgrade to Vue 2.7.16, which has the `setup()` that Vuelidate 2 needs. Fallback: do the Vuelidate work inside Step 4.
- Replace `validationMixin` with the v2 setup, and use `@vuelidate/validators` for the validators.
- Keep the current pattern where the validator key is the message text, so `v-error` and the i18n strings don't change.
- Port `v-error` to the v2 result shape.
- Done when: every form shows the same errors and blocks submit the same way. Cypress form specs pass.

### Step 4: Switch to Vue 3 + compat, vue-router 4, Vuex 4 (switch-over)
- Replace the dependencies: `vue` 3, `@vue/compat`, `@vue/compiler-sfc`, `vue-router` 4, `vuex` 4. Remove `vue-template-compiler`, `vue-template-es2015-compiler` and `@vue/component-compiler`.
- Rewrite `vue-plugin.js` on top of `@vue/compiler-sfc` (Pug templates, scoped SCSS, aliases and the cache stay). Configure `isCustomElement` for the Video.js elements. In production, minify each scoped style block with esbuild's CSS minifier (`transform` with the `css` loader), with a browser target that matches the JS build, and cache the result. Don't minify in development, same as today. Check one `:has()` component in a production build, and compare the bundle size with the Step 0 baseline.
- Rewrite `vue-inline-svg-plugin.js` to use the Vue 3 template compiler.
- Point the `vue` alias at the compat build without the template compiler, because Step 1 removed both uses of runtime compilation. Use the full compat build only if compat itself needs it during the transition.
- In `main.ts`, use `createApp`. Move `config.errorHandler` and `globalProperties` (`L`, `LTags`, `ALLOWED_URLS`) to the app, and call the Step 3 install functions on it.
- Router: `createRouter`/`createWebHistory('/app')`, a catch-all route with a path parameter, and `currentRoute.value`.
- Touch events: replace `vue2-touch-events` with `vue3-touch-events`. Keep the touch-device-only loading and the empty `v-touch` fallback on desktop in `init-vue-plugins.js`. Check the current version and API against its docs first. Keep the `v-touch:touchhold` and `v-touch:swipe.left` behaviour in `MessageBase.vue` the same, including the default thresholds.
- Directives: replace `vnode.context` with `binding.instance` in `vError.ts` and `Tooltip.vue`. Compat doesn't cover `vnode.context`, so form errors and tooltips would break without this. The hook renames stay in Step 9.
- Store: `createStore` and `app.use(store)`. Replace `Vue.observable` with `reactive`.
- Unwrap reactive state before saving it to IndexedDB or posting it to the service worker. Browsers can't copy Vue 3's proxies.
- Invite links: parse the hash from `window.location`, because router 4 decodes `$route.hash` and that corrupts some invite secrets.
- Done when: the app boots, logs in, and the main flows work in `grunt dev`, with compat warnings allowed. Unit tests pass. Run the Cypress suite and list any failures for the steps below.

### Step 5: Lifecycle and events
- Rename `beforeDestroy` to `beforeUnmount` and `destroyed` to `unmounted`.
- Add `emits` declarations to the components that emit events.
- Remove `.native`.
- Fold `$listeners` into `$attrs`. This includes the places that `await` a parent handler: `ButtonSubmit`, `UsersSelector`, `ProposalTemplate`, `Contribution`. They must keep their async behaviour.

### Step 6: v-model and .sync
- Change component `v-model` to `modelValue`/`update:modelValue` (Search, CopyableInput and anything else found).
- Change `.sync` to `v-model:prop` (proposal steps, Payments pagination and todo selection).

### Step 7: Reactivity cleanup
- Remove every `Vue.set`/`Vue.delete` and use plain assignment and `delete`. Most are in the chatroom Vuex module, identity, ChatMain and the payment forms.
- Check array watchers that now need `deep`.
- Remove the remaining `import Vue from 'vue'`.

### Step 8: Render functions, functional and async components
- Rewrite `i18n` as a Vue 3 render function, keeping the sanitize step and the `rel="noopener noreferrer"` rule.
- Make `TransitionExpand` a stateful or plain function component.
- Use `defineAsyncComponent` in `lazyPage`/`lazyModal`/`lazyComponent`, keeping the loading and error components.
- Port `RenderMessageWithMarkdown.ts` and `vStyle.js` to `h()` from `vue`.
- Replace `$children` in `Modal.vue` and `$parent.$refs` in `ProposalVoteOptions.vue`.

### Step 9: Directives
- Rename the directive hooks (`inserted` → `mounted`, `update` → `updated`, `unbind` → `unmounted`).

### Step 10: Vuelidate
Moved to Step 3b.

### Step 11: Router 4 cleanup
- Replace guards that use `next()` with return values where it makes the code simpler.
- Check how `router.push(...).catch(...)` behaves now that it doesn't throw on duplicate navigation.
- Make sure `list-item(tag='router-link')` and active-link classes render correctly.
- Check how `scrollBehavior` returns its position.

### Step 12: Transitions, attributes and other template changes
- Remove the old transition class names added in Step 1.
- Check `transition-group` wrappers, the new attribute behaviour (false/enumerated attributes), and `class`/`style` passing through `inheritAttrs: false`.

### Step 13: Third-party components and Vuex 4 typing
- Switch `emoji-mart-vue-fast` to its Vue 3 entry.
- Check the `vue-virtual-scroller` stub, the Video.js player components and the touch directive.
- Vuex 4: declare the `$store` type, remove the vuex 3 `paths` workaround in `tsconfig.json`, and use `useStore`-free Options API helpers unchanged.

### Step 14: Remove compat and finish
- Remove the `process.env.BUILD` define if nothing else needs it.
- Remove `@vue/compat` and point the `vue` alias at the standard ESM bundler build. Use the runtime-only build.
- Switch ESLint to `plugin:vue/vue3-essential` (or recommended), and check that `pug-lint-vue` still works.
- Update AGENTS.md (the architecture line and the Vue rules), `docs/src/Style-Guide.md`, and anything that mentions Vue 2 APIs.
- Record the final bundle size and test results against the Step 0 baseline.
- Done when: no compat warnings and all three CI gates pass (`grunt ci-test:unit`, `grunt ci-test:cypress`, lint/typecheck).

### Step 15 (optional): TypeScript support in SFC script blocks
- Background: Vue 3 supports TypeScript with the Options API through `<script lang="ts">` and `defineComponent` (https://vuejs.org/guide/typescript/options-api.html). The Vue 2.6 build could not do this.
- Make the new SFC plugin compile `<script lang="ts">` blocks.
- Add `vue-tsc` and run it from `npm run typecheck`, which also runs in CI. Check script blocks only at first, because checking Pug templates needs a separate plugin. Leave that for later.
- Update `shims.d.ts` so `.vue` imports from `.ts` files get real component types where possible.
- Convert one or two simple components to show it works.
- Done when: typecheck covers the converted components and still passes for the rest of the codebase.

### Step 16 (optional): Restore the type annotations removed from `.vue` files
- The TS migration (`2f491ac27`) removed Flow types from `.vue` files. Most were the `export default ({ ... }: Object)` cast, which has no type information. Those become `defineComponent({ ... })`.
- Restore the real annotations as TypeScript. These are method parameter and return types, for example in `ChatMain.vue` (`loadMoreMessages`, `processEvents`, `listenChatRoomActions`), the notification list, the key handlers and the banner options. Use that commit's diff as the source.
- Finish the `// TODO: use the banner types from bannerSlots ... after the Vue 3 migration` note.
- Limit the scope to the files that had real annotations, not all components.
- Known limits: values from `mapGetters`/`mapState` stay `any` until the Pinia step, and components with mixins get weaker inference.
- Done when: the restored components are `lang="ts"`, wrapped in `defineComponent`, and pass `vue-tsc`.

## Testing and verification

- Each step runs the cheap checks: `npm run eslint`, `npm run typecheck` and a dev build.
- Run the longer checks (`grunt test:unit`, the Cypress suite) at Steps 1, 3b, 4, 5 and 14, and when a step touches a covered flow. Ask before running them. Stop any `chel` left on ports 8000 and 8888 between runs.
- In Steps 4–13, watch for compat warnings in the console. Each step should leave fewer warnings than the one before.
- Test production builds by hand at least after Steps 4 and 14 (scoped CSS, `:has()` selectors, lazy chunks).
- Test the service worker, login/logout and multiple tabs in the browser after Step 4, because the store is replaced on login.

## Risks

- **Step 4 is large.** Vue 3 can't run vue-router 3, so the runtime switch and the router and store switch must land together, and the SFC build must change with them. Steps 1–3 exist to make this commit smaller.
- **Vuelidate 0.7 doesn't work under compat.** Step 3b replaces it first. If Vue 2.7 causes problems, that work merges into Step 4.
- **Silent changes.** Some differences give no build error and no compat warning. The plan marks them.
- **New SFC plugin.** Pug, scoped-style IDs, the cache and HMR behaviour in `grunt dev` must match the current plugin.
- **Reactivity differences.** Vue 3 uses proxies, so identity checks against stored objects, `Object.freeze`d data and `Object.create(null)` maps in the store need checking.
- **Service worker / cached dev bundles** can make the app look broken after the switch. Clear the dev service worker cache when results look odd.

## Open questions

1. ~~Should `i18n(compile)` keep runtime template compiling?~~ **Resolved:** remove it in Step 1 and use the runtime-only build. See "Bundle-size improvement".
2. ~~Touch gestures: `vue3-touch-events`, or a small in-house directive?~~ **Resolved:** use `vue3-touch-events`, the Vue 3 version of the same library, in Step 4. Fallback: a small in-house directive for the two gestures we use (long-press, left swipe), only if `vue3-touch-events` turns out to be unmaintained or incompatible.
3. ~~Scoped CSS minification after clean-css: esbuild's CSS minifier, `lightningcss`, or no minification for SFC styles?~~ **Resolved:** esbuild's CSS minifier, in Step 4. It is already a dependency and handles modern selectors.
4. ~~Should the mobile message-actions overlay be turned on again with `<Teleport>` as part of this work, or kept dormant?~~ **Resolved:** the component is unused. It is deleted in Step 2 with the other unused components.
5. ~~Should the planned PR be one PR with 15 commits, or split, for example Steps 1–3 as a separate PR to `master`?~~ **Resolved:** It's going to be single PR with multiple commits. The number of commits could be more than the step numbers, as I will decide to make the commits myself.

## Bundle-size improvement (tell the PM)

The app has always shipped Vue's full build, which includes the template compiler. Two things use the compiler. One is the root `#app` template in `frontend/index.html`, which Step 1 moves into `App.vue` so it is compiled at build time. The other is the `compile` prop of the global `i18n` component, which nothing in the app uses. That prop also couldn't work as intended: the translated string is sanitized first, and the sanitizer removes component tags like `<router-link>`. Nothing else compiles templates at runtime. `.vue` and `.svg` files are compiled at build time.

Measured on Vue 2.6.14 (minified, `NODE_ENV=production`), 2026-12-21:

| Build | Minified | Gzipped |
|---|---|---|
| Full (`vue.esm.js`, shipped today) | 101.6 KB | 37.8 KB |
| Runtime-only (`vue.runtime.esm.js`) | 69.0 KB | 25.4 KB |
| Saved | ~32 KB (-32%) | ~12 KB |

Other benefits:
- **Security:** the compiler runs generated code with `new Function`. The app has no Content Security Policy today. Without the compiler, a future policy won't need `'unsafe-eval'`. Translation content is also never run as template code.
- **Less to port:** the removed handler used Vue 2 internals (`_c`, `_v`).

To do: replace these numbers with the measured whole-bundle difference in Step 1, and with the Vue 3 numbers in Step 14.

Suggested PR description text:

> **Removed: `compile` prop of the `i18n` component.** It compiled translated strings as Vue templates in the browser, so they could contain components like `<router-link>`. Nothing used it, and it couldn't work as intended: the string is sanitized first, and the sanitizer strips component tags. We also moved the root template from `index.html` into `App.vue`. Those were the only two uses of Vue's template compiler in the browser, so we can now use Vue's runtime-only build (saves ~X KB gzipped, measured below). Removing the prop also removes a feature that ran translation content as template code, which would have required `'unsafe-eval'` under any future Content Security Policy.

## Fixed: production-only `:has()` bug (tell the PM)

Today, `@vue/component-compiler` minifies the scoped CSS in `.vue` files with clean-css v4, in production builds only. clean-css v4 predates `:has()` and rewrites `:has(.a .b)` into `:has(.a.b)`. This silently breaks those selectors in production while development works fine. One example was the chat menu bug in July 2026. The workaround has been to write `:has()` selectors without descendant spaces.

Step 4 removes clean-css. Scoped CSS is minified by esbuild instead. Checked on 2026-12-21 with esbuild 0.27.3: `:has(.c-menu .is-active)`, `:has(> .b .c)` and `:not(:has(.y .z))` all keep their spaces after minification.

After Step 4, new styles don't need the no-space workaround. Existing workaround selectors can stay as they are; changing them is optional.

## Done when

- `package.json` has no Vue 2–era packages (`vue-template-compiler`, `@vue/component-compiler`, `vuelidate` 0.x, `idle-vue`, `vue-clickaway`, `vue2-touch-events`, `portal-vue`, `@vue/compat`).
- The app runs on Vue 3, vue-router 4 and Vuex 4 with no compat warnings, and CI is green.
- Store usage has no Vue 2 reactivity calls and is ready for the Vuex → Pinia step.
