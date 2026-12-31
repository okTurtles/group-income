'use strict'

const path = require('path')
const { readFile } = require('fs').promises

const { compileTemplate } = require('@vue/compiler-sfc')

/**
 * Based on "rollup-plugin-vue-inline-svg" but better:
 * - Fix sourcemaps bug on original plugin.
 * - Remove useless attributes and add global CSS class.
 *
 * @param {Map} [options.cache]
 * @param {boolean} [options.debug]
 * @returns {Object}
 */
module.exports = ({ cache = null, debug = false } = {}) => {
  return {
    name: 'vue-inline-svg',
    setup (build) {
      build.onLoad({ filter: /[^/]\.svg$/ }, async (args) => {
        const resolvedPath = args.path

        if (cache && cache.has(resolvedPath)) {
          if (debug) {
            console.log('vue-inline-svg plugin: reading from cache')
          }
          return {
            contents: cache.get(resolvedPath),
            loader: 'js'
          }
        }
        const source = await readFile(resolvedPath, 'utf8')
        const svgName = path.basename(resolvedPath, '.svg')
        const svgClass = `svg-${svgName}`

        // Add global class automatically for theming customization.
        const svg = source
          // Vue's compiler doesn't accept XML declarations.
          .replace(/<\?xml[^]*?\?>/, '')
          .replace('<svg', `<svg class="${svgClass}"`)
        const { code, errors } = compileTemplate({
          source: svg,
          filename: resolvedPath,
          id: svgClass,
          compilerOptions: { comments: false },
          transformAssetUrls: false
        })
        if (errors.length > 0) {
          return { errors: errors.map(error => ({ text: error.message || error })) }
        }
        const contents = `${code}\nexport default { render }`

        if (cache) {
          cache.set(resolvedPath, contents)
        }
        return {
          contents,
          loader: 'js'
        }
      })
    }
  }
}
