import { useState } from 'react'
import blocked from '../../assets/name-blocked-resume-example.webp'
import full from '../../assets/resume-example.webp'
import { SearchIcon } from '../icons'
import { Lightbox } from '../HeadshotLightbox'

const EXAMPLES = {
  resume: {
    src: full,
    title: 'Example resume',
    alt: 'A one-page resume with a name and contact line at the top',
  },
  name_blocked_resume: {
    src: blocked,
    title: 'Example name-blocked resume',
    alt: 'The same resume with black boxes over the name and contact line',
  },
}

/**
 * The same resume with and without its name, one in each upload box. The name and
 * contact details are made up. Shows the top; pressing it shows the page.
 */
export function ResumeExample({ kind }: { kind: keyof typeof EXAMPLES }) {
  const { src, title, alt } = EXAMPLES[kind]
  const [enlarged, setEnlarged] = useState(false)
  return (
    <figure>
      <figcaption className="text-sm text-slate-600">Example</figcaption>
      <button
        type="button"
        onClick={() => setEnlarged(true)}
        aria-label={`${title}, view full size`}
        className="relative mt-1.5 block w-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-300"
      >
        <img
          src={src}
          alt={alt}
          width={918}
          height={1186}
          className="aspect-[3/2] w-full object-cover object-top"
        />
        <span aria-hidden className="absolute right-2.5 bottom-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-card text-bruin-700">
          <SearchIcon />
        </span>
      </button>
      {enlarged && (
        <Lightbox label={title} caption={title} onClose={() => setEnlarged(false)}>
          <img src={src} alt="" className="max-h-[85vh] max-w-[90vw] rounded-xl object-contain shadow-2xl" />
        </Lightbox>
      )}
    </figure>
  )
}
