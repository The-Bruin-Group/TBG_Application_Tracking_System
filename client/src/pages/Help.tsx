import { useState } from 'react'
import { Card, SectionHeading } from '../components/ui'
import { ChevronLeftIcon, ChevronRightIcon } from '../components/icons'

import dogGif from '../assets/dog.gif'
import satvikImg from '../assets/satvik.jpeg'
import satvik2Img from '../assets/satvik2.jpeg'
import rishvikImg from '../assets/rishvik.jpeg'
import reidAshwinImg from '../assets/reid_ashwin.jpeg'
import ryanImg from '../assets/ryan.jpeg'
import reidHaydenImg from '../assets/reid_hayden.jpeg'
import vivienneImg from '../assets/vivienne.jpeg'
import nitaImg from '../assets/nita.jpeg'
import surpriseImg from '../assets/surprise.png'
import coffeeChatsImg from '../assets/coffee-chats.webp'
import factsImg from '../assets/facts.jpg'
import { EasterEgg } from '../components/EasterEgg'

interface Faq {
  question: string
  answer: string
  images: string[]
}

const FAQS: Faq[] = [
  {
    question: "Hey something seems broken, what should I do and who should I report it to?",
    answer: "Say Wallahi 😿",
    images: [
      dogGif,
      satvikImg,
      satvik2Img
    ]
  },
  {
    question: "This system sucks and is hella butt, why would we ever use it?",
    answer: "Say that again to this face 😡",
    images: [rishvikImg]
  },
  {
    question: "These guys in coffee chats are acting like bots, what should I do?",
    answer: "Should have pregamed it 🤷",
    images: [coffeeChatsImg]
  },
  {
    question: "I'm having trouble deciding between candidates as everyone seems so qualified, what should I do?",
    answer: "At the end of the day its not that deep. ALWAYS remember this: if these characters managed to make it in, anyone can. 💀",
    images: [
      reidAshwinImg,
      ryanImg,
      reidHaydenImg,
      vivienneImg
    ]
  },
  {
    question: "I have been assigned nearly 100 comparisons and delibs start in an hour, what should I do?",
    answer: "You're cooked buddy",
    images: [nitaImg]
  },
  {
    question: "Hey dev team I have this really cool feature idea that will really improve the experience of the ATS, can I slack it to you?",
    answer: "",
    images: [factsImg]
  }
];

function FaqItem({ faq }: { faq: Faq }) {
  const [at, setAt] = useState(0)
  const many = faq.images.length > 1
  const turn = (by: number) => setAt((at + by + faq.images.length) % faq.images.length)
  const arrow = 'shrink-0 cursor-pointer rounded-full p-3 text-slate-700 hover:bg-slate-100'

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-medium text-slate-900 [&::-webkit-details-marker]:hidden">
        {faq.question}
        <ChevronRightIcon className="h-4 w-4 shrink-0 text-slate-600 transition-transform group-open:rotate-90" />
      </summary>
      <div className="pb-5">
        {faq.answer && <p className="text-base text-slate-700">{faq.answer}</p>}
        <div className="mt-3 flex items-center gap-2">
          {many && (
            <button type="button" onClick={() => turn(-1)} className={arrow} aria-label="Previous image">
              <ChevronLeftIcon />
            </button>
          )}
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <img src={faq.images[at]} alt="" className="max-h-[500px] max-w-full rounded-lg object-contain" />
            {many && (
              <p className="text-sm text-slate-600">
                {at + 1} of {faq.images.length}
              </p>
            )}
          </div>
          {many && (
            <button type="button" onClick={() => turn(1)} className={arrow} aria-label="Next image">
              <ChevronRightIcon />
            </button>
          )}
        </div>
      </div>
    </details>
  )
}

// YouTube IDs from the unlisted walkthrough recordings.
const ADMIN_VIDEO_ID = '4DdRS9r098Y'
const MEMBER_VIDEO_ID = 'bUIuCsX1z_Y'

function VideoCard({ videoId, title }: { videoId: string; title: string }) {
  return (
    <Card className="overflow-hidden">
      <iframe
        src={`https://www.youtube.com/embed/${videoId}?rel=0`}
        title={title}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
        className="block aspect-video w-full border-0 bg-slate-100 [color-scheme:light]"
      />
      <h2 className="px-6 py-4 text-base font-semibold text-slate-900">{title}</h2>
    </Card>
  )
}

export default function Help() {
  return (
    <div className="space-y-6 pb-8">
      <SectionHeading
        title="Help (Me) Center"
        subtitle="Learn how to navigate this super-duper awesome Applicant Tracking System!"
      />

      <div className="grid gap-6 md:grid-cols-2">
        <VideoCard videoId={MEMBER_VIDEO_ID} title="Member walkthrough" />
        <VideoCard videoId={ADMIN_VIDEO_ID} title="Admin walkthrough" />
      </div>

      <Card className="px-7 pt-6 pb-2">
        <h2 className="text-xl font-semibold text-slate-900">Questions</h2>
        <div className="mt-2 divide-y divide-slate-100">
          {FAQS.map((faq) => (
            <FaqItem key={faq.question} faq={faq} />
          ))}
        </div>
      </Card>

      <EasterEgg
        image={surpriseImg}
        title="You got a lil to nosy huh"
        message="Welp i guess you can see this... 👉👈 🥺"
      />
    </div>
  )
}
