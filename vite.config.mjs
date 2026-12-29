import { readFileSync, readdirSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
const sharedScrollMeasurement = 'let diffTop = b.documentTop - a.documentTop;'

export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['@codemirror/merge'] },
  plugins: [
    vue(),
    {
      name: 'chert-pdf-resources',
      generateBundle() {
        const root = 'node_modules/pdfjs-dist/'
        const emit = name => this.emitFile({
          type: 'asset', fileName: 'pdf/' + name, source: readFileSync(root + name),
        })
        emit('LICENSE')
        for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
          for (const name of readdirSync(root + folder)) {
            if (!/quickjs/i.test(name)) emit(folder + '/' + name)
          }
        }
      },
    },
    {
      name: 'chert-optional-grammars',
      enforce: 'pre',
      resolveId(source, importer) {
        // Markdown imports a full web editor even when HTML completion is disabled.
        if (source === '@codemirror/lang-html' && importer?.includes('/@codemirror/lang-markdown/'))
          return '\0chert-markdown-no-html'
      },
      load(id) {
        if (id === '\0chert-markdown-no-html')
          return 'export const html = () => ({support: [], language: {parser: null}}), htmlCompletionSource = () => null'
      },
      generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue
          for (const path of Object.keys(chunk.modules)) {
            if (/\/node_modules\/(?:(?:@codemirror\/lang-|@lezer\/)(?:rust|html|css|vue|javascript|python|xml|yaml)|lezer-toml)\//.test(path))
              this.error('Optional language bundled with Chert: ' + path)
          }
        }
      },
    },
    {
      name: 'chert-independent-merge-scroll',
      enforce: 'pre',
      transform(code, id) {
        if (!/\/node_modules\/@codemirror\/merge\/dist\/index\.js(?:\?|$)/.test(id)) return
        if (!code.includes(sharedScrollMeasurement))
          this.error('Review the CodeMirror MergeView alignment adjustment after upgrading the dependency.')
        // Independent scrollers must align the document origins before either pane is scrolled.
        return {
          code: code.replace(sharedScrollMeasurement,
            'let diffTop = (b.documentTop + b.scrollDOM.scrollTop * b.scaleY) - (a.documentTop + a.scrollDOM.scrollTop * a.scaleY);'),
          map: null,
        }
      },
    },
  ],
})
