import { GroupHeading, GuidanceDrawer, GuidanceList } from '../GuidancePanel'

/**
 * The final round interviewer's guide, from the officers' FINAL ROUND INTERVIEW
 * document.
 *
 * Held as a constant rather than seeded into round config for the same reason
 * the application rubric is (ApplicationCompare.tsx): there is no admin editor
 * for round config, every /api/scoring route is a GET, so the wording changes
 * by deploy either way and this keeps it in one obvious file.
 *
 * The document's own order is kept. It is not arbitrary: "Why consulting?"
 * comes before "Why TBG?" because the skip rule on Why TBG reads backwards
 * otherwise, and the fun questions come last because whether you reach them at
 * all depends on how the case ran.
 */

/** How long each part should take. Read before the interview, not during it. */
const TIMING = '10 to 15 min behavioral, 15 to 20 min case'

const TIMING_NOTE =
  "Not a big deal if they aren't able to finish stuff if they are producing good material."

const CONDUCT: string[] = [
  'Try to make the interviewee feel welcomed in the interview.',
  'Be enthusiastic. Smile, make eye contact.',
  'Be prepared to answer any questions about TBG or your experiences in the club.',
  'Guide the interviewee if they are stuck on the case, but do not provide them with the answer.',
  "Don't imply whether or not someone's accepted or rejected. Stay neutral.",
  'Provide feedback at the end.',
]

/**
 * The three that are always asked, each with the document's own skip rule.
 *
 * The rules are conditional rather than absolute because the first question
 * often answers the next two on its own, and asking anyway costs time the case
 * needs.
 */
const MUST_ASK: { question: string; note?: string }[] = [
  { question: 'Tell me about yourself / Walk me through your resume.' },
  {
    question: 'Why consulting?',
    note: 'If this is clearly answered in the previous question, no need to ask.',
  },
  {
    question: 'Why TBG?',
    note: 'If they go into depth on Why TBG in their Why Consulting you can skip this question. If they only touch upon it briefly then ask Why TBG.',
  },
]

const CHOOSE_TWO: string[] = [
  'Tell me about a time you worked on a team.',
  'Tell me about a time you showed leadership.',
  'Describe a difficult or complicated problem that you faced. How did you approach the problem and what was the result?',
  'Describe a time when you had to give a presentation without any preparation, or demonstrated communication skills.',
  "Can you describe a startup or business news you've read recently?",
  "Describe a time where you've used data to drive a recommendation.",
  'What do you see as your weakness and strength?',
  'Describe a time you failed and overcame a situation.',
]

const CASE_GUIDANCE: string[] = [
  'Aim for 15 to 20 minutes.',
  'Guide the interviewee if they are stuck, but do not provide them with the answer.',
]

const FUN_QUESTIONS: string[] = [
  'Ask about a hobby or interest they mention or list on their resume.',
  'If you could redo high school again, what would you do? (for freshmen)',
  'If you could go to a concert right now, whose would you go to and why?',
  'What is your Halloween costume going to be?',
  "What's one thing you want to do at UCLA before you graduate?",
  'What is your spirit animal and why?',
  'Anything fun you would like to ask.',
]

/** Which graded categories a section feeds, so the guide and the scorecards agree. */
function Scores({ label }: { label: string }) {
  return (
    <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">
      Scores: {label}
    </p>
  )
}

/** A question with the document's conditional attached beneath it. */
function QuestionWithNote({ question, note }: { question: string; note?: string }) {
  return (
    <li className="flex gap-2 text-xs leading-relaxed text-slate-700">
      <span aria-hidden className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-300" />
      <span>
        <span className="block">{question}</span>
        {note && <span className="mt-0.5 block italic text-slate-500">{note}</span>}
      </span>
    </li>
  )
}

/** A heading for a list within a section, e.g. "Must ask". */
function Instruction({ children }: { children: string }) {
  return <p className="text-xs font-semibold text-slate-900">{children}</p>
}

export function FinalRoundGuidelines({
  side = 'right',
  onClose,
}: {
  side?: 'right' | 'bottom'
  onClose: () => void
}) {
  return (
    <GuidanceDrawer
      title="Final round guidelines"
      side={side}
      className="max-w-lg"
      onClose={onClose}
    >
      <GroupHeading label="Before you start" />

      <section className="px-6 py-4">
        <p className="rounded-lg bg-bruin-50 px-3 py-2 text-xs font-semibold text-bruin-800">
          {TIMING}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">{TIMING_NOTE}</p>
        <GuidanceList points={CONDUCT} tone="bar" className="mt-3" />
      </section>

      <GroupHeading label="1 · Behavioral" />

      <section className="px-6 py-4">
        <Scores label="Walk Me Through Your Resume, Behavioral" />

        <div className="mt-3">
          <Instruction>Must ask</Instruction>
          <ul className="mt-2 space-y-2">
            {MUST_ASK.map((item) => (
              <QuestionWithNote key={item.question} question={item.question} note={item.note} />
            ))}
          </ul>
        </div>

        <div className="mt-4">
          <Instruction>Choose 2</Instruction>
          <GuidanceList points={CHOOSE_TWO} tone="bar" />
        </div>
      </section>

      <GroupHeading label="2 · Case" />

      <section className="px-6 py-4">
        <Scores label="Case" />
        <GuidanceList points={CASE_GUIDANCE} tone="bar" className="mt-3" />
      </section>

      <GroupHeading label="3 · Fun questions" />

      <section className="px-6 py-4">
        <Instruction>Choose 1 to 2 depending on how they are doing on time</Instruction>
        <GuidanceList points={FUN_QUESTIONS} tone="bar" />
      </section>
    </GuidanceDrawer>
  )
}
