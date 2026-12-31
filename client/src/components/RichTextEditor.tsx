import { useCallback, useEffect, useImperativeHandle, type ReactNode, type Ref } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import { Bold, Italic, Link as LinkIcon, Unlink } from 'lucide-react'

interface RichTextEditorProps {
  value: string
  onChange: (html: string) => void
  /** Lets a button outside put text where the cursor is. */
  ref?: Ref<TextInserter>
}

export interface TextInserter {
  insert: (text: string) => void
}

function Tool({
  label,
  on,
  disabled,
  onClick,
  children,
}: {
  label: string
  /** Left out for a button that does something rather than turning on. */
  on?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-9 w-9 items-center justify-center rounded-lg disabled:opacity-40 ${
        on ? 'bg-bruin-100 text-bruin-800' : 'text-slate-700 hover:bg-slate-100'
      }`}
    >
      {children}
    </button>
  )
}

export function RichTextEditor({ value, onChange, ref }: RichTextEditorProps) {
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
          'prose prose-slate max-w-none focus:outline-none min-h-60 px-4 py-3 text-base text-slate-900',
        'aria-label': 'Message',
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

  useImperativeHandle(ref, () => ({ insert: (text) => editor?.chain().focus().insertContent(text).run() }), [editor])

  const setLink = useCallback(() => {
    if (!editor) return
    const previousUrl = editor.getAttributes('link').href
    const url = window.prompt('Link address', previousUrl)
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
    <div className="mt-1.5 overflow-hidden rounded-lg border border-slate-400 bg-field focus-within:border-bruin-600 focus-within:ring-1 focus-within:ring-bruin-600">
      <div className="flex items-center gap-1 border-b border-slate-200 p-1.5">
        <Tool label="Bold" on={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
          <Bold size={16} />
        </Tool>
        <Tool label="Italic" on={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
          <Italic size={16} />
        </Tool>
        <Tool label="Add a link" on={editor.isActive('link')} onClick={setLink}>
          <LinkIcon size={16} />
        </Tool>
        <Tool label="Remove the link" disabled={!editor.isActive('link')} onClick={() => editor.chain().focus().unsetLink().run()}>
          <Unlink size={16} />
        </Tool>
      </div>
      <EditorContent editor={editor} />
    </div>
  )
}
