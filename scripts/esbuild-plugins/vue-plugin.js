// esbuild plugin for .vue files, with path aliasing support in at-import rules.
//
// Vue's official compiler (@vue/compiler-sfc) does the compiling, and this script passes the result to esbuild.
// We need our own script because the Vue team only maintains such integrations for Vite (@vitejs/plugin-vue)
// and webpack (vue-loader), not for esbuild.
'use strict'

const { createHash } = require('crypto')
const { readFile } = require('fs').promises
const { relative } = require('path')

// https://github.com/vuejs/core/tree/main/packages/compiler-sfc#api
// `vue/compiler-sfc` is the same package as `@vue/compiler-sfc`, but it also gives the compiler access to TypeScript.
// `<script setup lang='ts'>` needs that when `defineProps<Props>()` uses a type imported from another file.
const { compileScript, compileStyleAsync, compileTemplate, parse, rewriteDefault } = require('vue/compiler-sfc')
const esbuild = require('esbuild')

const { createAliasReplacer } = require('./utils.js')

const STYLE_INJECTOR = 'vue-style-injector'

/**
 * @param {Object} [options.aliases]
 * @param {Map} [options.cache]
 * @param {Object} [options.compilerOptions] - Options for Vue's template compiler.
 * @param {boolean} [options.debug]
 * @param {boolean} [options.production]
 * @returns {Object}
 */
module.exports = ({
  aliases = null, cache = null, compilerOptions = {}, debug = false, production = false
} = {}) => {
  const aliasReplacer = aliases ? createAliasReplacer(aliases) : null

  return {
    name: 'vue',
    setup (build) {
      build.onResolve({ filter: new RegExp(`^${STYLE_INJECTOR}$`) }, ({ path }) => ({ path, namespace: 'vue' }))
      build.onLoad({ filter: /./, namespace: 'vue' }, () => ({ contents: styleInjector }))

      build.onLoad({ filter: /[^/]\.vue$/ }, async ({ path }) => {
        const filename = relative(process.cwd(), path)
        if (cache && cache.has(filename)) {
          if (debug) console.log('vue plugin: reading from cache:', filename)
          return cache.get(filename)
        }
        const source = await readFile(path, 'utf8')
          .then(source => aliasReplacer ? aliasReplacer({ path, source }) : source)

        if (debug) console.log('vue plugin: compiling', filename)
        const result = await compile({ filename, source, compilerOptions, production })

        if (cache && result.contents) cache.set(filename, result)
        return result
      })
    }
  }
}

const compile = async ({ filename, source, compilerOptions, production }) => {
  try {
    // `pad` keeps the line numbers of the script the same as in the .vue file.
    const { descriptor, errors } = parse(source, { filename, pad: 'line', sourceMap: false })
    if (errors.length > 0) {
      return { errors: errors.map(convertError) }
    }
    const { script, scriptSetup, styles, template } = descriptor
    // Unique id of the component for its scoped styles (the `data-v-<id>` attributes).
    // Vue's compiler doesn't create it, so we have to pass it to the template and the styles ourselves.
    // See the example in the README: https://github.com/vuejs/core/tree/main/packages/compiler-sfc#api
    const id = createHash('sha256').update(filename + source).digest('hex').slice(0, 8)
    const scoped = styles.some(style => style.scoped)
    const isTS = (scriptSetup || script)?.lang === 'ts'

    // `<script setup>` has no `export default`: `compileScript()` builds the component from it, and also returns
    // `bindings`, the list of its variables that the template can use.
    // It needs its own `parse()` without `pad`, because the added lines would shift the positions it relies on.
    // See https://github.com/vuejs/core/tree/main/packages/compiler-sfc#api
    const setupResult = scriptSetup && compileScript(parse(source, { filename, sourceMap: false }).descriptor, {
      id,
      isProd: production,
      sourceMap: false,
      genDefaultAs: '__component__'
    })

    const templateResult = template && compileTemplate({
      source: template.content,
      filename,
      id,
      scoped,
      isProd: production,
      preprocessLang: template.lang,
      // So that Pug compiles `v-else` to `v-else`, not `v-else="v-else"` (Vue would try to parse the value).
      // Vue's Vite plugin does the same: https://github.com/vitejs/vite-plugin-vue/blob/main/packages/plugin-vue/src/template.ts
      preprocessOptions: { doctype: 'html' },
      compilerOptions: {
        ...compilerOptions,
        // Tells the template where each variable of `<script setup>` comes from (props, refs, imports...).
        ...(setupResult && { bindingMetadata: setupResult.bindings }),
        // Allows TypeScript syntax in the template of `lang='ts'` components.
        ...(isTS && { expressionPlugins: ['typescript'] })
      },
      // Keep URLs like `src='/assets/...'` as they are, instead of turning them into imports.
      transformAssetUrls: false
    })
    const styleResults = await Promise.all(styles.map(style => compileStyleAsync({
      source: style.content,
      filename,
      id,
      scoped: style.scoped,
      isProd: production,
      preprocessLang: style.lang
    })))
    const compileErrors = [templateResult, ...styleResults].flatMap(result => result ? result.errors : [])
    if (compileErrors.length > 0) {
      return { errors: compileErrors.map(convertError) }
    }
    const css = await Promise.all(styleResults.map(({ code }) => production ? minifyCSS(code) : code))

    // Put the compiled pieces together into one JS module: take the component from the script, attach the
    // render function, styles and other metadata to it, then export it. Based on:
    // - the example in the compiler's README: https://github.com/vuejs/core/tree/main/packages/compiler-sfc#api
    // - Vue's official Vite plugin: https://github.com/vitejs/vite-plugin-vue/blob/main/packages/plugin-vue/src/main.ts
    return {
      // The Vue compiler leaves the types of `lang='ts'` scripts in, so esbuild has to remove them
      // (it doesn't check them, `vue-tsc` does).
      loader: isTS ? 'ts' : 'js',
      contents: [
        setupResult
          ? setupResult.content
          : rewriteDefault(script ? script.content : 'export default {}', '__component__', isTS ? ['typescript'] : []),
        templateResult && templateResult.code.replace('export function render(', 'function __render__('),
        templateResult && '__component__.render = __render__',
        scoped && `__component__.__scopeId = 'data-v-${id}'`,
        !production && `__component__.__file = ${JSON.stringify(filename)}`,
        css.length > 0 && `import { injectStyles } from '${STYLE_INJECTOR}'`,
        css.length > 0 && `injectStyles(__component__, '${id}', ${JSON.stringify(css)})`,
        'export default __component__'
      ].filter(Boolean).join('\n')
    }
  } catch (error) {
    return {
      errors: [
        {
          text: `Could not compile Vue single-file component: ${error}`,
          detail: error
        }
      ]
    }
  }
}

const minifyCSS = async (css) => (await esbuild.transform(css, { loader: 'css', minify: true })).code

// Runs in the browser. Adds a component's styles to the page when its first instance is created, so that
// the styles of a parent component always come before the ones of its children, which can then override them.
//
// We need our own injector because of a limitation of using Vue 3 with esbuild: Vue 3's compiler only returns
// the CSS as a string, and esbuild doesn't load the CSS of lazy-loaded components. Vite and webpack handle this themselves.
//
// Based on `createInjector` and the `beforeCreate` hook in Vue 2's component compiler:
// https://github.com/vuejs/vue-component-compiler/blob/master/src/assembler.ts
const styleInjector = `
const injected = new Set()

export function injectStyles (component, id, styles) {
  const inject = () => {
    if (injected.has(id)) return
    injected.add(id)
    for (const css of styles) {
      const element = document.createElement('style')
      element.textContent = css
      document.head.appendChild(element)
    }
  }
  component.beforeCreate = [].concat(component.beforeCreate || [], inject)
}
`

function convertError (error) {
  if (typeof error === 'string') {
    return { text: error }
  }
  if (error instanceof Error) {
    return { text: error.message }
  }
  throw new Error(`Cannot convert Vue compiler error: ${error}`)
}
