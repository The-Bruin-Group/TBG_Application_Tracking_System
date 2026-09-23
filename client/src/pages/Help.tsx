import { useState } from 'react'
import { Card } from '../components/ui'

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
import lilhariImg from '../assets/lil-hari.jpg'
import factsImg from '../assets/facts.jpg'

const FAQS = [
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
    image: rishvikImg
  },
  {
    question: "These guys in coffee chats are acting like bots, what should I do?",
    answer: "Should have pregamed it 🤷",
    image: lilhariImg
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
    image: nitaImg
  },
  {
    question: "Hey dev team I have this really cool feature idea that will really improve the experience of the ATS, can I slack it to you?",
    answer: "",
    image: factsImg
  }
];

function FaqItem({ faq }: { faq: any }) {
  const [currentImageIndex, setCurrentImageIndex] = useState(0)
  
  // Normalize images: accept either 'images' array or 'image' string
  const imageList = faq.images ? faq.images : (faq.image ? [faq.image] : [])
  const hasImages = imageList.length > 0
  
  const handlePrev = (e: React.MouseEvent) => {
    e.preventDefault()
    setCurrentImageIndex(prev => prev > 0 ? prev - 1 : imageList.length - 1)
  }
  
  const handleNext = (e: React.MouseEvent) => {
    e.preventDefault()
    setCurrentImageIndex(prev => prev < imageList.length - 1 ? prev + 1 : 0)
  }

  return (
    <Card className="p-0 shadow-sm border border-slate-200 overflow-hidden">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between p-5 font-medium text-slate-900 [&::-webkit-details-marker]:hidden">
          <span className="flex items-start gap-2">
            <span className="text-bruin-800 font-bold">Q.</span>
            {faq.question}
          </span>
          <span className="transition-transform duration-200 group-open:rotate-180">
            <svg className="h-5 w-5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </span>
        </summary>
        <div className="px-5 pb-5 text-sm text-slate-600 border-t border-slate-100">
          <div className="ml-6 pt-2 whitespace-pre-wrap">
            {faq.answer}
          </div>
          {hasImages && (
            <div className="ml-6 mt-4 flex items-center gap-3">
              {imageList.length > 1 && (
                <button 
                  onClick={handlePrev} 
                  className="shrink-0 flex items-center justify-center h-8 w-8 bg-white hover:bg-slate-50 text-slate-800 rounded-full shadow-sm border border-slate-200 transition-colors cursor-pointer"
                  aria-label="Previous image"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7"/>
                  </svg>
                </button>
              )}
              
              <div className="relative flex-1 flex justify-center bg-slate-50/50 rounded-lg border border-slate-200/50 overflow-hidden">
                <img 
                  src={imageList[currentImageIndex]} 
                  alt="FAQ visual"
                  className="max-w-full h-auto max-h-[500px] object-contain rounded-lg"
                />
                {imageList.length > 1 && (
                  <div className="absolute bottom-3 inset-x-0 flex justify-center gap-1.5">
                    {imageList.map((_: any, i: number) => (
                      <span 
                        key={i} 
                        className={`block h-1.5 w-1.5 rounded-full transition-colors shadow-sm ${i === currentImageIndex ? 'bg-bruin-800' : 'bg-slate-300'}`} 
                      />
                    ))}
                  </div>
                )}
              </div>

              {imageList.length > 1 && (
                <button 
                  onClick={handleNext} 
                  className="shrink-0 flex items-center justify-center h-8 w-8 bg-white hover:bg-slate-50 text-slate-800 rounded-full shadow-sm border border-slate-200 transition-colors cursor-pointer"
                  aria-label="Next image"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/>
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>
      </details>
    </Card>
  )
}

// YouTube IDs from the unlisted walkthrough recordings.
const ADMIN_VIDEO_ID = '4DdRS9r098Y'
const MEMBER_VIDEO_ID = 'bUIuCsX1z_Y'

function isRealVideoId(id: string) {
  return Boolean(id && !id.includes('YOUTUBE_VIDEO_ID'))
}

function VideoEmbedCard({ videoId, title }: { videoId: string; title: string }) {
  if (isRealVideoId(videoId)) {
    return (
      <Card className="overflow-hidden p-0 shadow-sm border border-slate-200">
        <div className="aspect-video w-full bg-slate-50 flex items-center justify-center relative">
          <iframe
            src={`https://www.youtube.com/embed/${videoId}?rel=0`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="absolute inset-0 w-full h-full border-0"
          />
        </div>
      </Card>
    )
  }

  return (
    <Card className="overflow-hidden p-0 shadow-sm border border-slate-200">
      <div className="aspect-video w-full bg-slate-50/80 flex flex-col items-center justify-center p-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-200/70 text-slate-500 mb-3">
          <svg className="h-6 w-6 ml-0.5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </div>
        <p className="text-sm font-semibold text-slate-800">{title}</p>
        <p className="mt-1 text-xs text-slate-500">Walkthrough video coming soon</p>
      </div>
    </Card>
  )
}

export default function Help() {
  const [showEasterEgg, setShowEasterEgg] = useState(false)

  return (
    <div className="space-y-7 relative pb-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Help (Me) Center
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Learn how to navigate this super-duper awesome Applicant Tracking System!
          </p>
        </div>
      </div>
      
      {/* Video Placeholders */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Walkthroughs
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <VideoEmbedCard videoId={ADMIN_VIDEO_ID} title="Admin Walkthrough" />
          <VideoEmbedCard videoId={MEMBER_VIDEO_ID} title="Member Walkthrough" />
        </div>
      </section>

      {/* FAQs */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          FAQ
        </h2>
        <div className="space-y-3">
          {FAQS.map((faq, index) => (
            <FaqItem key={index} faq={faq} />
          ))}
        </div>
      </section>

      {/* Easter Egg Trigger */}
      <button 
        onClick={() => setShowEasterEgg(true)}
        className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 w-8 h-10 hover:scale-110 hover:-rotate-12 transition-all cursor-pointer z-40 focus:outline-none"
        title="Surprise!"
        aria-label="Secret button"
      >
        <svg viewBox="0 0 100 120" className="w-full h-full drop-shadow-md text-bruin-800">
          <path 
            d="M 50 0 C 15 0 0 50 0 80 C 0 110 20 120 50 120 C 80 120 100 110 100 80 C 100 50 85 0 50 0 Z" 
            fill="currentColor"
          />
          <path d="M 0 60 Q 25 80 50 60 T 100 60" fill="none" className="stroke-bruin-300" strokeWidth="6" />
          <path d="M 0 80 Q 25 100 50 80 T 100 80" fill="none" className="stroke-bruin-300" strokeWidth="6" />
        </svg>
      </button>

      {/* Easter Egg Modal */}
      {showEasterEgg && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-in fade-in duration-200"
          onClick={() => setShowEasterEgg(false)}
        >
          <div 
            className="relative max-w-sm w-full bg-white rounded-2xl shadow-2xl p-6 text-center animate-in zoom-in-95 duration-200"
            onClick={e => e.stopPropagation()}
          >
            <button 
              onClick={() => setShowEasterEgg(false)}
              className="absolute top-3 right-3 text-slate-400 hover:text-slate-600 p-1 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
              </svg>
            </button>
            <h3 className="text-xl font-display font-bold text-slate-900 mb-2">You got a lil to nosy huh</h3>
            <p className="text-sm text-slate-600 mb-4">
              {/* Replace this text with your custom easter egg message */}
              Welp i guess you can see this... 👉👈 🥺
            </p>
            <img 
              src={surpriseImg} 
              alt="Easter egg" 
              className="w-full h-auto rounded-lg shadow-sm border border-slate-200"
            />
          </div>
        </div>
      )}
    </div>
  )
}
