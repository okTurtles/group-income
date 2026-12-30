'use strict'

import type { JSONObject } from '@chelonia/lib/types'

import sbp from '@sbp/sbp'
import { handleFetchResult } from './utils/misc.ts'

// Loaded by both the tabs and the service worker, each of which has its own
// translation table.

// Used by 'backend/translations/get'
// Do not include 'english.json' here unless the browser might need to download it.
// https://appmakers.substack.com/p/bcp-47-language-codes-list
const languageFileMap = new Map([
  ['fr', 'french.json'],
  ['ru', 'russian.json'],
  ['ko', 'korean.json'],
  ['es', 'spanish.json'],
  ['ja', 'japanese.json'],
  ['uk', 'ukrainian.json'],
  ['pt', 'portuguese.json'],
  ['zh', 'chinese.json']
])

export default (sbp('sbp/selectors/register', {
  /**
   * Fetches a JSON object containing translation strings for a given language.
   *
   * @param language - A BPC-47 language tag like the value of `navigator.language`.
   *
   * @see The 'translations/init' SBP selector in `@common/translations.ts`.
   */
  async 'backend/translations/get' (language: string): Promise<JSONObject | null | undefined> {
    // The language code is usually the first part of the language tag.
    const [languageCode] = language.toLowerCase().split('-')
    const languageFileName = languageFileMap.get(languageCode) || ''

    if (languageFileName !== '') {
      return await fetch(`${sbp('okTurtles.data/get', 'API_URL')}/assets/strings/${languageFileName}`)
        .then(handleFetchResult('json'))
    }
  }
}) as string[])
