import { useState } from 'react'
import { Card } from '../components/ui'

const FAQS = [
  {
    question: "Hey something seems broken, what should I do and who should I report it to?",
    answer: "Say Wallahi 😿",
    images: [
      "src/assets/satvik.jpeg",
      "src/assets/satvik2.jpeg"
    ]
  },
  {
    question: "This system sucks and is hella butt, why would we ever use it?",
    answer: "Say that again to this face 😡",
    image: "src/assets/rishvik.jpeg"
  },
  {
    question: "I'm having trouble deciding between candidates as everyone seems so qualified, what should I do?",
    answer: "At the end of the day its not that deep as remember these dudes made it into the club 💀",
    images: [
      "src/assets/reid_ashwin.jpeg",
      "src/assets/ryan.jpeg",
      "src/assets/reid_hayden.JPG",
      "src/assets/vivienne.jpeg"
    ]
  },
  {
    question: "I have been assigned nearly 100 comparisons and delibs start in an hour, what should I do?",
    answer: "You're cooked buddy",
    image: "src/assets/nita.jpeg"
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

export default function Help() {
  return (
    <div className="space-y-7">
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
          Video Walkthroughs
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Admin Video */}
          <Card className="overflow-hidden p-0 shadow-sm border border-slate-200">
            <div className="aspect-video w-full bg-slate-50 flex items-center justify-center relative">
              <iframe
                src="https://www.youtube.com/embed/YOUTUBE_VIDEO_ID_ADMIN?rel=0"
                title="Admin Walkthrough"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="absolute inset-0 w-full h-full border-0"
              />
            </div>
          </Card>

          {/* Member Video */}
          <Card className="overflow-hidden p-0 shadow-sm border border-slate-200">
            <div className="aspect-video w-full bg-slate-50 flex items-center justify-center relative">
              <iframe
                src="https://www.youtube.com/embed/YOUTUBE_VIDEO_ID_MEMBER?rel=0"
                title="Member Walkthrough"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="absolute inset-0 w-full h-full border-0"
              />
            </div>
          </Card>
        </div>
      </section>

      {/* FAQs */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Frequently Asked Questions
        </h2>
        <div className="space-y-3">
          {FAQS.map((faq, index) => (
            <FaqItem key={index} faq={faq} />
          ))}
        </div>
      </section>
    </div>
  )
}
