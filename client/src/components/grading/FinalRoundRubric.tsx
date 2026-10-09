import { GroupHeading, GuidanceDrawer } from '../GuidancePanel'
import { bandSelected } from './ScoreScale'

/**
 * What a 5, 4, 3, 2 and 1 mean in each section of the final round, from the
 * officers' scoring table.
 *
 * This is NOT in `rubric_bands`, deliberately. The table supports a
 * `category_key`, so fifteen per-section rows are expressible, but the seed
 * writes null and GradingScreen drops the column on the way through, applying
 * one band list to all three score cards. Routing this through the database
 * would therefore mean a migration plus regrouping on the client, and the
 * payoff would be these bullets rendering inside every score card, which turns
 * the grading column into a wall of text. A panel is both cheaper and the
 * better place to read reference material you consult once and then recall.
 *
 * The section keys match `round_categories` for the final round, so a section
 * here and a score card there cannot silently come apart.
 */

type RubricSection = {
  /** Matches the round_categories key. */
  key: string
  /** The officers' wording, which is wordier than the score card's label. */
  heading: string
  bands: { score: number; title: string; points: string[] }[]
}

/**
 * The Case section is the generic casing craft, not one case's answer key.
 *
 * The officers keep two versions of this column: this one, and a second written
 * against a specific case (revenue streams, fixed and variable costs, payback
 * period, valuing a business). The case itself is handed out separately and
 * changes between cycles, so the case-specific column would be stale the moment
 * the case changed. This column is about how someone cases, which holds.
 */
const SECTIONS: RubricSection[] = [
  {
    key: 'resume_walkthrough',
    heading: 'Walk Me Through Your Resume',
    bands: [
      {
        score: 5,
        title: 'High',
        points: [
          'Went above and beyond explaining the experiences on their resume',
          'Answered deeper questions about their experiences',
        ],
      },
      { score: 4, title: 'High Maybe', points: ['Proficiently explained their experiences'] },
      {
        score: 3,
        title: 'Maybe',
        points: [
          "Explained some of the experiences on their resume, but couldn't explain some or lacked meaningful experiences",
        ],
      },
      {
        score: 2,
        title: 'Low Maybe',
        points: [
          'Could not expand on the experiences on their resume',
          'Failed to answer questions about their resume',
        ],
      },
      { score: 1, title: 'Low', points: ['Could not explain the experiences on their resume'] },
    ],
  },
  {
    key: 'behavioral',
    heading: 'Other Behavioral Questions',
    bands: [
      {
        score: 5,
        title: 'High',
        points: [
          'Gave excellent examples of leadership, collaboration, and accomplishment and elaborated on them',
          'Gave relevant and unique responses to "Why TBG" and "Why Consulting"',
          'Was very personable and easy to talk to',
        ],
      },
      {
        score: 4,
        title: 'High Maybe',
        points: [
          'Gave strong examples of positive characteristics',
          'Gave relevant responses to "Why TBG" and "Why Consulting"',
          'Was easy to talk to',
        ],
      },
      {
        score: 3,
        title: 'Maybe',
        points: [
          'Struggled with 1-2 questions, but had relevant examples of leadership, collaboration, and accomplishments',
        ],
      },
      {
        score: 2,
        title: 'Low Maybe',
        points: [
          'Struggled with multiple questions',
          'May have been slightly off-putting towards the interviewer',
        ],
      },
      {
        score: 1,
        title: 'Low',
        points: [
          'Could not give any examples of their positive characteristics and/or was mean/rude to the interviewer',
        ],
      },
    ],
  },
  {
    key: 'case',
    heading: 'Case',
    bands: [
      {
        score: 5,
        title: 'High',
        points: [
          'Went above and beyond',
          'Asked relevant clarifying questions',
          'Provided buckets',
          'Provided a logical, multi-step framework',
          'No mental math errors',
          'Arrived at a final answer',
          'Common sense checked their final answer',
        ],
      },
      {
        score: 4,
        title: 'High Maybe',
        points: [
          'Asked clarifying questions',
          'Included relevant buckets',
          'Provided a logical multi-step framework',
          'Arrived at a final answer',
          '1-2 mental math errors',
          'Final answer was not too accurate',
        ],
      },
      {
        score: 3,
        title: 'Maybe',
        points: ['Established a logical multi-step framework', 'Produced a final answer'],
      },
      {
        score: 2,
        title: 'Low Maybe',
        points: [
          'Understood some basic concepts of casing, but did not establish a multi-step framework to respond',
        ],
      },
      {
        score: 1,
        title: 'Low',
        points: ['Did not provide buckets', 'Did not have any understanding of casing'],
      },
    ],
  },
]

/**
 * One band.
 *
 * The score chip carries the same fill the grading surfaces give a chosen score
 * (`bandSelected`), so the 5 a grader reads here is the colour they will see
 * once they pick it.
 */
function Band({ score, title, points }: { score: number; title: string; points: string[] }) {
  return (
    <li className="flex gap-3 px-6 py-3">
      <span
        className={`tabular mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold ${bandSelected(
          score,
        )}`}
      >
        {score}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900">{title}</span>
        <ul className="mt-1 space-y-1">
          {points.map((point) => (
            <li key={point} className="flex gap-2 text-xs leading-relaxed text-slate-600">
              <span aria-hidden className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-300" />
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </span>
    </li>
  )
}

export function FinalRoundRubric({
  side = 'right',
  onClose,
}: {
  side?: 'right' | 'bottom'
  onClose: () => void
}) {
  return (
    <GuidanceDrawer title="Final round rubric" side={side} className="max-w-xl" onClose={onClose}>
      {SECTIONS.map((section) => (
        <div key={section.key}>
          <GroupHeading label={section.heading} />
          <ol className="divide-y divide-slate-100">
            {section.bands.map((band) => (
              <Band key={band.score} score={band.score} title={band.title} points={band.points} />
            ))}
          </ol>
        </div>
      ))}
    </GuidanceDrawer>
  )
}
