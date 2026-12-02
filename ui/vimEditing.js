import { CodeMirror, getCM, vim, Vim } from '@replit/codemirror-vim'
import { ViewPlugin } from '@codemirror/view'

const panes = new WeakMap()
CodeMirror.commands.undo = (editor) => panes.get(editor.cm6)?.undo()
CodeMirror.commands.redo = (editor) => panes.get(editor.cm6)?.redo()
CodeMirror.commands.save = (editor) => panes.get(editor.cm6)?.save()
Vim.defineEx('undo', 'u', CodeMirror.commands.undo)
Vim.defineEx('redo', 'red', CodeMirror.commands.redo)

export function vimEditing(callbacks) {
  return [
    vim(),
    ViewPlugin.define((view) => {
      const editor = getCM(view)
      panes.set(view, callbacks)
      function report(event) {
        callbacks.mode(event?.mode || editor?.state.vim?.mode || 'normal')
      }
      editor?.on('vim-mode-change', report)
      report()
      return {
        destroy() {
          editor?.off('vim-mode-change', report)
          panes.delete(view)
        },
      }
    }),
  ]
}
