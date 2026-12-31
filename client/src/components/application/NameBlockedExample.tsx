import { useState } from 'react'
import example from '../../assets/name-blocked-resume-example.webp'
import { SearchIcon } from '../icons'
import { Lightbox } from '../HeadshotLightbox'

/** A resume with its name and contact details blacked out. Shows the top; pressing it shows the page. */
export function NameBlockedExample() {
  const [enlarged, setEnlarged] = useState(false)
  return (
    <figure className="mt-4">
      <figcaption className="text-sm text-slate-600">Example</figcaption>
      <button
        type="button"
        onClick={() => setEnlarged(true)}
        aria-label="View the example resume full size"
        className="relative mt-1.5 block w-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-300"
      >
        <img
          src={example}
          alt="A one-page resume with black boxes over the name and the contact line at the top"
          width={918}
          height={1186}
          className="aspect-[3/2] w-full object-cover object-top"
        />
        <span aria-hidden className="absolute right-2.5 bottom-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-card text-bruin-700">
          <SearchIcon />
        </span>
      </button>
      {enlarged && (
        <Lightbox label="Example name-blocked resume" caption="Example name-blocked resume" onClose={() => setEnlarged(false)}>
          <img src={example} alt="" className="max-h-[85vh] max-w-[90vw] rounded-xl object-contain shadow-2xl" />
        </Lightbox>
      )}
    </figure>
  )
}
