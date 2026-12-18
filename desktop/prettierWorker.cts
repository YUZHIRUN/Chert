import { parentPort, workerData } from 'node:worker_threads'
import { join } from 'node:path'

// Standalone ignores workspace configuration and third-party plugins.
async function format() {
  const { folder, group, text, width, tabs } = workerData
  const prettier = require(join(folder, 'standalone.js'))
  const names = group === 'json' ? ['babel', 'estree'] : ['markdown']
  const plugins = names.map(name => require(join(folder, 'plugins', name + '.js')))
  return prettier.format(text, {
    parser: group, plugins, tabWidth: width, useTabs: tabs, endOfLine: 'lf', embeddedLanguageFormatting: 'off',
  })
}
format().then(text => parentPort?.postMessage({ text }), error => parentPort?.postMessage({ error: String(error.message) }))
