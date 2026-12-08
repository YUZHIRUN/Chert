import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
const sharedScrollMeasurement = 'let diffTop = b.documentTop - a.documentTop;'

export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['@codemirror/merge'] },
  plugins: [
    vue(),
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
