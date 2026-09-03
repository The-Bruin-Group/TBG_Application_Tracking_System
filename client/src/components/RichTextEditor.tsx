import { useCallback, useEffect } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import { Bold, Italic, Link as LinkIcon, Unlink } from 'lucide-react'

interface RichTextEditorProps {
  value: string
  onChange: (html: string) => void
  placeholder?: string
}

export function RichTextEditor({ value, onChange, placeholder }: RichTextEditorProps) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
      }),
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          class: 'text-bruin-600 underline',
        },
      }),
    ],
    content: value,
    editorProps: {
      attributes: {
        class:
          'prose prose-sm prose-slate max-w-none focus:outline-none min-h-[150px] px-3 py-2 border-t border-slate-200',
      },
    },
    onUpdate: ({ editor }: any) => {
      onChange(editor.getHTML())
    },
  })

  // Sync in externally-changed content (e.g. templates loaded async from the
  // API after mount, or a programmatic reset). `content:` above only applies at
  // creation, so without this the editor keeps showing whatever it mounted
  // with. Guard on equality so typing — which round-trips through onChange back
  // into `value` — doesn't reset the selection on every keystroke. The second
  // arg (emitUpdate) is false so this sync doesn't re-fire onUpdate.
  useEffect(() => {
    if (!editor) return
    if (value !== editor.getHTML()) {
      editor.commands.setContent(value, false)
    }
  }, [editor, value])

  const setLink = useCallback(() => {
    if (!editor) return
    const previousUrl = editor.getAttributes('link').href
    const url = window.prompt('URL', previousUrl)
    if (url === null) return
    if (url === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
  }, [editor])

  if (!editor) {
    return null
  }

  return (
    <div className="rounded-md border border-slate-300 bg-white overflow-hidden focus-within:border-bruin-500 focus-within:ring-1 focus-within:ring-bruin-500">
      <div className="flex items-center gap-1 bg-slate-50 px-2 py-1.5 border-b border-slate-200">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={`p-1.5 rounded text-slate-600 hover:bg-slate-200 transition-colors ${
            editor.isActive('bold') ? 'bg-slate-200 text-slate-900' : ''
          }`}
          title="Bold"
        >
          <Bold size={16} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={`p-1.5 rounded text-slate-600 hover:bg-slate-200 transition-colors ${
            editor.isActive('italic') ? 'bg-slate-200 text-slate-900' : ''
          }`}
          title="Italic"
        >
          <Italic size={16} />
        </button>
        <div className="w-px h-4 bg-slate-300 mx-1" />
        <button
          type="button"
          onClick={setLink}
          className={`p-1.5 rounded text-slate-600 hover:bg-slate-200 transition-colors ${
            editor.isActive('link') ? 'bg-slate-200 text-slate-900' : ''
          }`}
          title="Set Link"
        >
          <LinkIcon size={16} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().unsetLink().run()}
          disabled={!editor.isActive('link')}
          className="p-1.5 rounded text-slate-600 hover:bg-slate-200 transition-colors disabled:opacity-50 disabled:hover:bg-transparent"
          title="Remove Link"
        >
          <Unlink size={16} />
        </button>
      </div>
      <EditorContent editor={editor} placeholder={placeholder} />
    </div>
  )
}
