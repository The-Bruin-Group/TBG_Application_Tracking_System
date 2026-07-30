import type {
  Application,
  ApplicationStatus,
  ApplicantPool,
  Cycle,
  Demographics,
  FirstGen,
  Gender,
  InterviewSlot,
  PairwiseComparison,
  RaceEthnicity,
  Review,
  RubricBand,
  School,
  Stage,
  User,
} from '../types'

/** Club members who review applications, plus the admins running the cycle. */
export const users: User[] = [
  { id: 'u_admin', full_name: 'Priya Raman', email: 'priya@bruingroup.org', role: 'admin' },
  { id: 'u_admin2', full_name: 'Theo Brandt', email: 'theo@bruingroup.org', role: 'admin' },
  { id: 'u_m1', full_name: 'Marcus Webb', email: 'marcus@bruingroup.org', role: 'member' },
  { id: 'u_m2', full_name: 'Sofia Alvarez', email: 'sofia@bruingroup.org', role: 'member' },
  { id: 'u_m3', full_name: 'Danny Kwon', email: 'danny@bruingroup.org', role: 'member' },
  { id: 'u_m4', full_name: 'Imani Clarke', email: 'imani@bruingroup.org', role: 'member' },
  { id: 'u_m5', full_name: 'Ben Ortiz', email: 'ben@bruingroup.org', role: 'member' },
  { id: 'u_app', full_name: 'Jordan Ellis', email: 'jellis@ucla.edu', role: 'applicant' },
  { id: 'u_app2', full_name: 'Avery Chen', email: 'avery.chen@ucla.edu', role: 'applicant' },
]

/**
 * The written prompts for this cycle. Reviewers score each one separately, so
 * `id` is the stable key — editing `prompt` text never orphans a score.
 */
export const PROMPTS = [
  { id: 'why', prompt: 'Why do you want to join The Bruin Group?' },
  { id: 'impact', prompt: 'Describe a time you drove a measurable result on a team.' },
  { id: 'case', prompt: 'A campus coffee shop is losing money. Where do you start?' },
] as const

export const PROMPT_IDS = PROMPTS.map((p) => p.id)

/** Fall 2026 mock seed data treats class of 2030 applicants as freshmen. */
function applicantPoolFor(gradYear: number): ApplicantPool {
  return gradYear >= 2030 ? 'freshman' : 'sophomore_plus'
}

/**
 * What each score is supposed to mean. Written down so two reviewers looking at
 * the same resume land in the same neighborhood — the scoreboard's calibration
 * column is only meaningful if everyone is grading against the same words.
 */
export const RESUME_RUBRIC: RubricBand[] = [
  { score: 5, title: 'Exceptional', detail: 'Multiple roles they clearly owned, each with a number attached. Would be a strong candidate anywhere.' },
  { score: 4, title: 'Strong', detail: 'Real responsibility somewhere — a lead role, an internship with output, or something they built and shipped.' },
  { score: 3, title: 'Solid', detail: 'Involved and consistent, but the impact is described rather than measured.' },
  { score: 2, title: 'Thin', detail: 'Membership without responsibility. Titles with no work behind them.' },
  { score: 1, title: 'No signal', detail: 'Little to evaluate, or nothing beyond coursework.' },
]

export const RESPONSE_RUBRIC: RubricBand[] = [
  { score: 5, title: 'Exceptional', detail: 'Specific, self-aware, and reasoned. Tells you something the resume could not.' },
  { score: 4, title: 'Strong', detail: 'Concrete example with a clear why. Answers the prompt that was asked.' },
  { score: 3, title: 'Solid', detail: 'Reasonable and on-topic, but could have been written by half the pool.' },
  { score: 2, title: 'Generic', detail: 'Restates the prompt. No evidence, no specificity.' },
  { score: 1, title: 'No effort', detail: 'One line, off-topic, or clearly unedited.' },
]

/** Generic 1–5 guidance shown on the live interview rounds. */
export const INTERVIEW_RUBRIC: RubricBand[] = [
  { score: 5, title: 'Exceptional', detail: 'Among the best you have seen this cycle. No reservations.' },
  { score: 4, title: 'Strong', detail: 'Clearly above bar. A minor gap at most.' },
  { score: 3, title: 'On the fence', detail: 'Fine, but nothing that separates them from the pool.' },
  { score: 2, title: 'Below bar', detail: 'A real concern you can name specifically.' },
  { score: 1, title: 'No', detail: 'Would not move forward under any read.' },
]

// ---------------------------------------------------------------------------
// Per-round grading configuration
// ---------------------------------------------------------------------------

/** One thing a reviewer scores in a given round. */
export interface GradeCategory {
  id: string
  label: string
}

export interface RoundConfig {
  /** How the reviewer's name for this round reads in the UI. */
  title: string
  /**
   * What the grading screen renders on the left:
   * - `application` — the resume plus written responses, with the two-tab layout
   * - `interview` — candidate context for reference, scored on live categories
   * - `none` — this round is deliberation, not grading
   */
  surface: 'application' | 'interview' | 'none'
  categories: GradeCategory[]
  /** Guidance bands for the `interview` surface. */
  guidance: RubricBand[]
}

/**
 * What each round grades. Changing round changes the whole grading surface —
 * this is the single source both the screen and the seed data read from, so the
 * two can never drift.
 *
 * `decision` is deliberation rather than grading, but keeps a category set so
 * the committee scores seeded at that stage still aggregate.
 */
export const ROUND_CONFIG: Record<Stage, RoundConfig> = {
  application: {
    title: 'Resume screen',
    surface: 'application',
    categories: [
      { id: 'resume', label: 'Resume' },
      { id: 'why', label: 'Response 1' },
      { id: 'impact', label: 'Response 2' },
      { id: 'case', label: 'Response 3' },
    ],
    guidance: [],
  },
  coffee_chat: {
    title: 'Coffee chat',
    surface: 'interview',
    categories: [
      { id: 'cc_motivation', label: 'Motivation & fit' },
      { id: 'cc_communication', label: 'Communication' },
      { id: 'cc_curiosity', label: 'Curiosity & questions' },
    ],
    guidance: INTERVIEW_RUBRIC,
  },
  group_showcase: {
    title: 'Group showcase',
    surface: 'interview',
    categories: [
      { id: 'gi_collaboration', label: 'Collaboration' },
      { id: 'gi_problem_solving', label: 'Problem-solving' },
      { id: 'gi_communication', label: 'Communication' },
      { id: 'gi_leadership', label: 'Leadership' },
    ],
    guidance: INTERVIEW_RUBRIC,
  },
  final_round: {
    title: 'Final round',
    surface: 'interview',
    categories: [
      { id: 'fi_structure', label: 'Structure' },
      { id: 'fi_analysis', label: 'Analysis' },
      { id: 'fi_business', label: 'Business sense' },
      { id: 'fi_communication', label: 'Communication' },
    ],
    guidance: INTERVIEW_RUBRIC,
  },
  decision: {
    title: 'Decision',
    surface: 'none',
    categories: [
      { id: 'fi_structure', label: 'Structure' },
      { id: 'fi_analysis', label: 'Analysis' },
      { id: 'fi_business', label: 'Business sense' },
      { id: 'fi_communication', label: 'Communication' },
    ],
    guidance: [],
  },
}

/** Score-key list for a round — what `isComplete` checks against. */
export function categoryIdsFor(stage: Stage): string[] {
  return ROUND_CONFIG[stage].categories.map((c) => c.id)
}

interface Seed {
  id: string
  name: string
  email: string
  year: number
  major: string
  gpa: number
  /** Day in September 2026 the application came in. */
  day: number
  stage: Stage
  status: ApplicationStatus
  dem: [Gender, RaceEthnicity[], FirstGen, School]
  headline: string
  exp: [org: string, role: string, dates: string, bullet: string][]
  skills: string
  why: string
  impact: string
  kase: string
  reviewers: string[]
}

function build(seed: Seed): Application {
  const demographics: Demographics = {
    gender: seed.dem[0],
    race_ethnicity: seed.dem[1],
    first_gen: seed.dem[2],
    school: seed.dem[3],
  }

  return {
    id: seed.id,
    applicant_id: seed.id === 'a_001' ? 'u_app2' : `u_${seed.id}`,
    full_name: seed.name,
    email: seed.email,
    grad_year: seed.year,
    applicant_pool: applicantPoolFor(seed.year),
    major: seed.major,
    gpa: seed.gpa,
    submitted_at: `2026-09-${String(seed.day).padStart(2, '0')}T18:00:00Z`,
    stage: seed.stage,
    status: seed.status,
    resume_url: '/resume-placeholder.pdf',
    name_blocked_resume_filename: `name_blocked_${seed.id}.pdf`,
    name_blocked_resume_url: '/resume-placeholder.pdf',
    responses: [
      { prompt_id: 'why', prompt: PROMPTS[0].prompt, answer: seed.why },
      { prompt_id: 'impact', prompt: PROMPTS[1].prompt, answer: seed.impact },
      { prompt_id: 'case', prompt: PROMPTS[2].prompt, answer: seed.kase },
    ],
    assigned_reviewer_ids: seed.reviewers,
    demographics,
  }
}

const seeds: Seed[] = [
  {
    id: 'a_001', name: 'Jordan Ellis', email: 'jellis@ucla.edu', year: 2028,
    major: 'Business Economics', gpa: 3.81, day: 28,
    stage: 'group_showcase', status: 'in_progress',
    dem: ['nonbinary', ['white'], 'no', 'letters_science'],
    headline: 'Econ sophomore · student-run fund analyst',
    exp: [
      ['Bruin Value Fund', 'Junior Analyst', 'Jan 2026 – present', 'Pitched two long positions to a 30-person investment committee; one was funded.'],
      ['Westwood Robotics (HS)', 'Treasurer', '2023 – 2024', 'Turned a $400 deficit into $2.1k reserves by cutting merch SKUs from nine to three.'],
    ],
    skills: 'Excel modeling, SQL, Python, public speaking',
    why: 'I want structured exposure to real client work before recruiting season, and TBG is the only group on campus that pairs case training with actual engagements.',
    impact: 'I ran merch resale for my robotics team and moved us from a $400 deficit to $2.1k in reserves over one season by cutting SKUs from nine to three.',
    kase: 'I would separate traffic from ticket size first — a revenue problem and a cost problem look identical on the P&L but have opposite fixes.',
    reviewers: ['u_m1', 'u_m2'],
  },
  {
    id: 'a_002', name: 'Chloe Nakamura', email: 'cnakamura@ucla.edu', year: 2027,
    major: 'Applied Mathematics', gpa: 3.94, day: 27,
    stage: 'final_round', status: 'in_progress',
    dem: ['woman', ['asian'], 'no', 'letters_science'],
    headline: 'Math junior · quant research intern',
    exp: [
      ['Bell Labs West', 'Research Intern', 'Summer 2026', 'Built a forecasting model that cut inventory error 18% against the prior baseline.'],
      ['Foundations (dance team)', 'Logistics Lead', '2024 – present', 'Rebuilt rehearsal scheduling for 40 dancers; conflicts dropped roughly 70%.'],
    ],
    skills: 'Python, R, stochastic modeling, LaTeX',
    why: 'I have the quantitative half down and want the communication half. TBG members present to real stakeholders every quarter.',
    impact: 'Built the scheduling model for our 40-person dance team; cut rehearsal conflicts by roughly 70%.',
    kase: 'Start with unit economics per drink, then look at footfall by hour to see whether the problem is demand or margin.',
    reviewers: ['u_m2', 'u_m3'],
  },
  {
    id: 'a_003', name: 'Andre Boateng', email: 'aboateng@ucla.edu', year: 2030,
    major: 'Political Science', gpa: 3.62, day: 29,
    stage: 'coffee_chat', status: 'in_progress',
    dem: ['man', ['black'], 'yes', 'letters_science'],
    headline: 'PoliSci first-year · campaign organizer',
    exp: [
      ['CALPIRG', 'Field Organizer', 'Sep 2025 – present', 'Signed up 900 students in three weeks by shifting from tabling to dorm-floor captains.'],
      ['Oakland City Council', 'Summer Fellow', 'Summer 2025', 'Drafted constituent-response templates adopted office-wide.'],
    ],
    skills: 'Stakeholder outreach, policy memos, Google Analytics',
    why: 'I want to test whether consulting is actually the path before I commit two years of recruiting to it.',
    impact: 'Organized a voter registration drive that signed up 900 students in three weeks by switching to dorm-floor captains.',
    kase: 'Ask what changed recently — a business newly losing money usually has one identifiable break, not a slow drift.',
    reviewers: ['u_m1', 'u_m4'],
  },
  {
    id: 'a_004', name: 'Mei-Lin Zhao', email: 'mzhao@ucla.edu', year: 2028,
    major: 'Cognitive Science', gpa: 3.75, day: 26,
    stage: 'decision', status: 'accepted',
    dem: ['woman', ['asian'], 'no', 'letters_science'],
    headline: 'CogSci sophomore · research team lead',
    exp: [
      ['UCLA Decision Lab', 'Undergrad Lead', '2025 – present', 'Led five researchers through IRB approval and data collection on a 12-week timeline.'],
      ['Peer Learning Lab', 'Facilitator', '2025', 'Ran weekly stats workshops averaging 25 attendees.'],
    ],
    skills: 'Experiment design, R, qualitative coding, facilitation',
    why: 'The group project round is the reason I applied — I learn fastest with people watching.',
    impact: 'Led a 5-person research team through IRB approval and data collection on a 12-week timeline.',
    kase: 'Segment customers first. Losing money on students but making it on faculty is a very different problem than losing on both.',
    reviewers: ['u_m2', 'u_m3'],
  },
  {
    id: 'a_005', name: 'Tobias Grant', email: 'tgrant@ucla.edu', year: 2027,
    major: 'Statistics', gpa: 3.40, day: 29,
    stage: 'application', status: 'in_progress',
    dem: ['man', ['white'], 'no', 'letters_science'],
    headline: 'Stats junior · data analytics intern',
    exp: [
      ['Kaiser Permanente', 'Analytics Intern', 'Summer 2026', 'Automated a weekly report that had been costing an analyst six hours.'],
      ['UCLA Rec', 'Intramural Referee', '2024 – present', 'Scheduled and officiated 60+ games per quarter.'],
    ],
    skills: 'SQL, Tableau, Python, dbt',
    why: 'I want the case reps. My internship was all SQL and no client contact.',
    impact: 'Automated a weekly report at my internship that had been taking an analyst six hours.',
    kase: 'Look at the menu — coffee shops usually bleed on the low-margin food they added to compete.',
    reviewers: ['u_m1', 'u_m3'],
  },
  {
    id: 'a_006', name: 'Rachel Osei', email: 'rosei@ucla.edu', year: 2030,
    major: 'Economics', gpa: 3.88, day: 25,
    stage: 'group_showcase', status: 'rejected',
    dem: ['woman', ['black'], 'no', 'letters_science'],
    headline: 'Econ first-year · chapter treasurer',
    exp: [
      ['Kappa Alpha Theta', 'Treasurer', '2025 – present', 'Rebuilt dues collection; delinquency fell from 22% to 6%.'],
      ['Bruin Consulting Prep', 'Member', '2025 – present', 'Completed 12 practice cases.'],
    ],
    skills: 'Excel, budgeting, QuickBooks',
    why: 'TBG alumni placement speaks for itself.',
    impact: 'As treasurer I rebuilt the dues collection process and cut delinquency from 22% to 6%.',
    kase: 'I would benchmark against comparable shops nearby.',
    reviewers: ['u_m1', 'u_m2'],
  },
  {
    id: 'a_007', name: 'Sam Ferreira', email: 'sferreira@ucla.edu', year: 2028,
    major: 'Mechanical Engineering', gpa: 3.55, day: 28,
    stage: 'application', status: 'in_progress',
    dem: ['man', ['hispanic_latino'], 'yes', 'engineering'],
    headline: 'MechE sophomore · Bruin Racing subteam lead',
    exp: [
      ['Bruin Racing', 'Chassis Lead', '2025 – present', 'Delivered the chassis 4kg under target while leading eight engineers.'],
      ['Tesla', 'Manufacturing Intern', 'Summer 2026', 'Reduced a fixture changeover from 12 to 7 minutes.'],
    ],
    skills: 'SolidWorks, FEA, MATLAB, DFM',
    why: 'Engineering taught me to build things; I want to learn how anyone decides what is worth building.',
    impact: 'Led the chassis subteam for Bruin Racing and delivered 4kg under our weight target.',
    kase: 'Fixed versus variable costs. Westwood rent is brutal and may simply exceed what the location can support.',
    reviewers: ['u_m3', 'u_m5'],
  },
  {
    id: 'a_008', name: 'Priyanka Desai', email: 'pdesai@ucla.edu', year: 2027,
    major: 'Business Economics', gpa: 3.70, day: 27,
    stage: 'coffee_chat', status: 'in_progress',
    dem: ['woman', ['asian'], 'no', 'letters_science'],
    headline: 'Biz Econ junior · founded a tutoring service',
    exp: [
      ['Westwood Tutors (self-founded)', 'Founder', '2024 – present', 'Grew to ~$800/month in revenue while carrying 20 units.'],
      ['Deloitte', 'Summer Scholar', 'Summer 2026', 'Shadowed a supply-chain diagnostic for a regional grocer.'],
    ],
    skills: 'Excel, PowerPoint, client comms, pricing',
    why: 'I want a smaller cohort than the 200-person pre-business clubs.',
    impact: 'Ran a tutoring side business to about $800/month while taking 20 units.',
    kase: 'Talk to the baristas. They know exactly which hours are dead and which items get thrown out.',
    reviewers: ['u_m1', 'u_m2'],
  },
  {
    id: 'a_009', name: 'Elliot Vance', email: 'evance@ucla.edu', year: 2030,
    major: 'Computer Science', gpa: 3.92, day: 29,
    stage: 'group_showcase', status: 'in_progress',
    dem: ['man', ['white', 'asian'], 'no', 'engineering'],
    headline: 'CS first-year · shipped a tool 1,200 students use',
    exp: [
      ['BruinPlan (self-founded)', 'Creator', '2025 – present', 'Built a course planner adopted by ~1,200 students in one quarter.'],
      ['Hack on the Hill', 'Organizer', '2026', 'Ran logistics for a 300-person hackathon.'],
    ],
    skills: 'TypeScript, React, Postgres, product sense',
    why: 'I can already build the product; I want to understand the market it lands in.',
    impact: 'Shipped a course-planning tool that about 1,200 students used last fall.',
    kase: 'Check whether the loss is real or an accounting artifact — owner salary and depreciation hide in there.',
    reviewers: ['u_m2', 'u_m4'],
  },
  {
    id: 'a_010', name: 'Nadia Haddad', email: 'nhaddad@ucla.edu', year: 2028,
    major: 'Global Studies', gpa: 3.66, day: 24,
    stage: 'decision', status: 'withdrawn',
    dem: ['woman', ['mena'], 'no', 'letters_science'],
    headline: 'Global Studies sophomore · field study coordinator',
    exp: [
      ['UCLA Global Health', 'Field Coordinator', 'Summer 2026', 'Coordinated a 3-week study in Amman for eight students.'],
      ['Model UN', 'Head Delegate', '2025 – present', 'Led a 14-person travel delegation.'],
    ],
    skills: 'Arabic, logistics, research, negotiation',
    why: 'Interested in international development consulting specifically.',
    impact: 'Coordinated a 3-week field study in Amman for eight students, start to finish.',
    kase: 'Understand who the customer actually is before touching the numbers.',
    reviewers: ['u_m3', 'u_m5'],
  },
  {
    id: 'a_011', name: 'Wesley Park', email: 'wpark@ucla.edu', year: 2028,
    major: 'Economics', gpa: 3.58, day: 26,
    stage: 'final_round', status: 'in_progress',
    dem: ['man', ['asian'], 'no', 'letters_science'],
    headline: 'Econ sophomore · nonprofit analyst',
    exp: [
      ['Swipe Out Hunger', 'Data Volunteer', '2025 – present', 'Mapped meal-swipe demand and reallocated 2,000 swipes to higher-need dorms.'],
      ['Undergrad Econ Society', 'VP Finance', '2026 – present', 'Managed a $9k annual budget.'],
    ],
    skills: 'Excel, Stata, grant writing',
    why: 'The engagement model is what sold me — I want to hand a client something they actually use.',
    impact: 'Reallocated 2,000 unused meal swipes to higher-need dorms after mapping demand by building.',
    kase: 'Break revenue into transactions times average ticket, then attack whichever side is off trend.',
    reviewers: ['u_m4', 'u_m5'],
  },
  {
    id: 'a_012', name: 'Gabriela Nunez', email: 'gnunez@ucla.edu', year: 2030,
    major: 'Sociology', gpa: 3.71, day: 30,
    stage: 'application', status: 'in_progress',
    dem: ['woman', ['hispanic_latino'], 'yes', 'letters_science'],
    headline: 'Sociology first-year · community program lead',
    exp: [
      ['UCLA Community Programs', 'Program Assistant', '2025 – present', 'Restructured a mentorship match process; retention rose from 61% to 84%.'],
      ['LAUSD', 'Peer Tutor', '2024 – 2025', 'Tutored 15 students weekly in algebra.'],
    ],
    skills: 'Survey design, SPSS, Spanish, facilitation',
    why: 'I want to bring qualitative rigor into rooms that usually only count things.',
    impact: 'Restructured our mentorship matching and pushed retention from 61% to 84% in one year.',
    kase: 'Figure out who stopped coming. Churn tells you more than a P&L in a business this small.',
    reviewers: ['u_m1', 'u_m4'],
  },
  {
    id: 'a_013', name: 'Owen Fitzgerald', email: 'ofitz@ucla.edu', year: 2027,
    major: 'History', gpa: 3.33, day: 30,
    stage: 'application', status: 'rejected',
    dem: ['man', ['white'], 'no', 'letters_science'],
    headline: 'History junior',
    exp: [
      ['Campus Bookstore', 'Sales Associate', '2025 – present', 'Handled register and inventory counts.'],
      ['Daily Bruin', 'Contributor', '2024 – 2025', 'Wrote six opinion columns.'],
    ],
    skills: 'Writing, research, editing',
    why: 'I think consulting would be a good career and I want to learn more about it.',
    impact: 'I helped keep inventory organized at the bookstore during rush week.',
    kase: 'I would look at the financial statements and see what is going wrong.',
    reviewers: ['u_m3', 'u_m5'],
  },
  {
    id: 'a_014', name: 'Aisha Rahman', email: 'arahman@ucla.edu', year: 2028,
    major: 'Bioengineering', gpa: 3.84, day: 25,
    stage: 'coffee_chat', status: 'in_progress',
    dem: ['woman', ['asian', 'mena'], 'no', 'engineering'],
    headline: 'BioE sophomore · medtech intern',
    exp: [
      ['Abbott', 'R&D Intern', 'Summer 2026', 'Ran validation on a sensor revision that cut false positives by 11%.'],
      ['Biomedical Engineering Society', 'Outreach Chair', '2025 – present', 'Doubled event attendance to ~120.'],
    ],
    skills: 'MATLAB, regulatory basics, CAD, technical writing',
    why: 'Healthcare consulting is the specific target and TBG has placed three people there.',
    impact: 'Doubled BMES event attendance to about 120 by moving from email blasts to lab-by-lab recruiting.',
    kase: 'Compare against a peer shop with the same footprint — if margins differ, the problem is operations, not the market.',
    reviewers: ['u_m2', 'u_m5'],
  },
  {
    id: 'a_015', name: 'Marcus Delgado', email: 'mdelgado@ucla.edu', year: 2030,
    major: 'Design | Media Arts', gpa: 3.49, day: 28,
    stage: 'application', status: 'in_progress',
    dem: ['man', ['hispanic_latino'], 'yes', 'arts_architecture'],
    headline: 'DMA first-year · freelance brand designer',
    exp: [
      ['Freelance', 'Brand Designer', '2024 – present', 'Delivered identity work for four small businesses in Boyle Heights.'],
      ['ASUCLA', 'Design Intern', '2026', 'Produced campaign assets for student government elections.'],
    ],
    skills: 'Figma, Illustrator, brand strategy, client management',
    why: 'Every design brief I get is really a business question in disguise. I want the vocabulary.',
    impact: 'Rebranded a family restaurant and their weekend covers went up about 30% over two months.',
    kase: 'Walk in and look at it. Layout, signage, and line flow decide throughput at a coffee shop.',
    reviewers: ['u_m4', 'u_m5'],
  },
  {
    id: 'a_016', name: 'Hannah Lieberman', email: 'hlieberman@ucla.edu', year: 2027,
    major: 'Business Economics', gpa: 3.79, day: 26,
    stage: 'coffee_chat', status: 'rejected',
    dem: ['woman', ['white'], 'no', 'letters_science'],
    headline: 'Biz Econ junior · PE summer analyst',
    exp: [
      ['Leonard Green', 'Summer Analyst', 'Summer 2026', 'Built diligence models on two consumer targets.'],
      ['Bruin Investment Group', 'Analyst', '2025 – present', 'Covered the retail vertical.'],
    ],
    skills: 'LBO modeling, Excel, Capital IQ',
    why: 'Rounding out my resume before full-time recruiting.',
    impact: 'Built two diligence models over the summer that partners used in IC discussions.',
    kase: 'Pull the P&L, find the largest cost line, and pressure-test it.',
    reviewers: ['u_m1', 'u_m2'],
  },
  {
    id: 'a_017', name: 'Kenji Watanabe', email: 'kwatanabe@ucla.edu', year: 2028,
    major: 'Physics', gpa: 3.90, day: 29,
    stage: 'application', status: 'in_progress',
    dem: ['man', ['asian'], 'no', 'letters_science'],
    headline: 'Physics sophomore · observatory data assistant',
    exp: [
      ['Mount Wilson', 'Data Assistant', '2026', 'Rewrote a reduction pipeline; nightly processing fell from 4h to 40min.'],
      ['Society of Physics Students', 'Treasurer', '2025 – present', 'Managed a $4k budget.'],
    ],
    skills: 'Python, numerical methods, C++',
    why: 'I want to see whether the problem-solving I like transfers outside a lab.',
    impact: 'Rewrote a data reduction pipeline and took nightly processing from four hours to forty minutes.',
    kase: 'Estimate the break-even cup count first, then check whether the store is even physically capable of serving it.',
    reviewers: ['u_m3', 'u_m4'],
  },
  {
    id: 'a_018', name: 'Simone Baptiste', email: 'sbaptiste@ucla.edu', year: 2030,
    major: 'Ethnomusicology', gpa: 3.68, day: 27,
    stage: 'application', status: 'rejected',
    dem: ['woman', ['black'], 'yes', 'music'],
    headline: 'Ethnomusicology first-year · festival production',
    exp: [
      ['JazzReggae Festival', 'Production Assistant', '2026', 'Coordinated artist logistics for a two-day, 6,000-attendee event.'],
      ['Herb Alpert Outreach', 'Teaching Artist', '2025 – present', 'Taught weekly workshops at two LAUSD schools.'],
    ],
    skills: 'Event ops, budgeting, Ableton, teaching',
    why: 'The arts world needs people who can read a budget. I want to be one of them.',
    impact: 'Coordinated artist logistics for a 6,000-person festival and came in under the hospitality budget.',
    kase: 'Check the hours. A shop open at times nobody wants coffee is paying labor for nothing.',
    reviewers: ['u_m2', 'u_m5'],
  },
  {
    id: 'a_019', name: 'Diego Marquez', email: 'dmarquez@ucla.edu', year: 2028,
    major: 'Economics', gpa: 3.52, day: 30,
    stage: 'application', status: 'rejected',
    dem: ['man', ['hispanic_latino'], 'no', 'letters_science'],
    headline: 'Econ sophomore',
    exp: [
      ['Chipotle', 'Shift Lead', '2024 – present', 'Managed closing shifts for a six-person crew.'],
      ['Econ Society', 'Member', '2025 – present', 'Attended weekly speaker events.'],
    ],
    skills: 'Excel, customer service, Spanish',
    why: 'I heard good things about the club from a friend.',
    impact: 'As a shift lead I made sure closing got done on time.',
    kase: 'Lower prices to get more customers in the door.',
    reviewers: ['u_m1', 'u_m3'],
  },
  {
    id: 'a_020', name: 'Yuna Choi', email: 'ychoi@ucla.edu', year: 2027,
    major: 'Psychobiology', gpa: 3.86, day: 24,
    stage: 'decision', status: 'accepted',
    dem: ['woman', ['asian'], 'no', 'letters_science'],
    headline: 'Psychobiology junior · clinic operations volunteer',
    exp: [
      ['UCLA Mobile Clinic', 'Operations Volunteer', '2025 – present', 'Redesigned patient intake; average wait dropped from 50 to 31 minutes.'],
      ['Cedars-Sinai', 'Research Assistant', 'Summer 2026', 'Managed data collection across three study sites.'],
    ],
    skills: 'Process mapping, R, patient comms, Korean',
    why: 'I have watched good clinical operations fail on bad process and I want the toolkit to fix that.',
    impact: 'Redesigned intake at the mobile clinic and cut average patient wait from 50 minutes to 31.',
    kase: 'Time the queue at peak. If people are walking out of the line, no pricing change fixes the revenue.',
    reviewers: ['u_m3', 'u_m4'],
  },
  {
    id: 'a_021', name: 'Tomas Novak', email: 'tnovak@ucla.edu', year: 2030,
    major: 'Computer Science', gpa: 3.61, day: 30,
    stage: 'coffee_chat', status: 'in_progress',
    dem: ['man', ['white'], 'no', 'engineering'],
    headline: 'CS first-year · startup intern',
    exp: [
      ['Lumen (seed-stage)', 'Engineering Intern', 'Summer 2026', 'Shipped an onboarding flow that lifted activation from 34% to 47%.'],
      ['ACM at UCLA', 'Workshop Lead', '2026 – present', 'Taught a six-week intro track to ~40 students.'],
    ],
    skills: 'Go, React, growth analytics',
    why: 'I want to know why the features I build get prioritized in the first place.',
    impact: 'Shipped an onboarding rewrite that took activation from 34% to 47% over six weeks.',
    kase: 'Split the funnel: foot traffic past the door, conversion to purchase, then basket size.',
    reviewers: ['u_m1', 'u_m5'],
  },
  {
    id: 'a_022', name: 'Layla Osman', email: 'losman@ucla.edu', year: 2028,
    major: 'Public Affairs', gpa: 3.77, day: 25,
    stage: 'group_showcase', status: 'in_progress',
    dem: ['woman', ['black', 'mena'], 'yes', 'letters_science'],
    headline: 'Public Affairs sophomore · city policy intern',
    exp: [
      ['LA Mayor’s Office', 'Policy Intern', 'Summer 2026', 'Analyzed permit backlogs and proposed a triage rule adopted as a pilot.'],
      ['Bruin Advocacy', 'Campaign Lead', '2025 – present', 'Ran a housing petition that gathered 3,400 signatures.'],
    ],
    skills: 'Policy analysis, Excel, stakeholder mapping, Arabic',
    why: 'Public-sector problems are consulting problems with worse data. I want practice on both.',
    impact: 'Analyzed permit backlogs at the Mayor’s Office and proposed a triage rule that became a pilot.',
    kase: 'Ask what the shop is actually for. If it is a study space that sells coffee, the whole cost structure is mispriced.',
    reviewers: ['u_m2', 'u_m4'],
  },
  {
    id: 'a_023', name: 'Ethan Brooks', email: 'ebrooks@ucla.edu', year: 2027,
    major: 'Theater', gpa: 3.44, day: 29,
    stage: 'application', status: 'in_progress',
    dem: ['man', ['white'], 'no', 'theater_film'],
    headline: 'Theater junior · production manager',
    exp: [
      ['UCLA Theater', 'Production Manager', '2025 – present', 'Delivered four mainstage shows on a $22k season budget.'],
      ['Geffen Playhouse', 'Marketing Intern', 'Summer 2026', 'Tested subject lines that raised email open rate by 9 points.'],
    ],
    skills: 'Budgeting, scheduling, negotiation, copywriting',
    why: 'Producing theater is project management with worse margins. I want to see the discipline version.',
    impact: 'Delivered a four-show mainstage season on a $22k budget without going over.',
    kase: 'Look at waste. Pastry thrown out at close is pure margin on the floor.',
    reviewers: ['u_m4', 'u_m5'],
  },
  {
    id: 'a_024', name: 'Ana Sofia Reyes', email: 'areyes@ucla.edu', year: 2030,
    major: 'Nursing', gpa: 3.83, day: 26,
    stage: 'coffee_chat', status: 'in_progress',
    dem: ['woman', ['hispanic_latino'], 'yes', 'nursing'],
    headline: 'Nursing first-year · clinic volunteer',
    exp: [
      ['Venice Family Clinic', 'Volunteer', '2025 – present', 'Built a Spanish-language intake sheet now used at two sites.'],
      ['Student Health Advocates', 'Peer Educator', '2026 – present', 'Ran 12 wellness workshops.'],
    ],
    skills: 'Patient intake, Spanish, scheduling, EHR basics',
    why: 'Healthcare delivery is broken in ways that are operational, not clinical. I want to work on that half.',
    impact: 'Built a Spanish-language intake sheet that two clinic sites adopted as standard.',
    kase: 'Ask staff where the day falls apart. They can name the bottleneck faster than the data can.',
    reviewers: ['u_m1', 'u_m2'],
  },
  {
    id: 'a_025', name: 'Julian Wright', email: 'jwright@ucla.edu', year: 2028,
    major: 'Economics', gpa: 3.65, day: 28,
    stage: 'decision', status: 'rejected',
    dem: ['man', ['white', 'black'], 'no', 'letters_science'],
    headline: 'Econ sophomore · consulting club veteran',
    exp: [
      ['180 Degrees Consulting', 'Analyst', '2025 – present', 'Delivered a pricing study for a local nonprofit.'],
      ['Bruin Entrepreneurs', 'Events Chair', '2025 – 2026', 'Ran a pitch night with 200 attendees.'],
    ],
    skills: 'Excel, PowerPoint, market sizing',
    why: 'I want to keep building on the consulting work I already do.',
    impact: 'Delivered a pricing study that a nonprofit client used to reset their fee schedule.',
    kase: 'Size the market first, then work down to what share this shop should be capturing.',
    reviewers: ['u_m3', 'u_m5'],
  },
]

export const applications: Application[] = seeds.map(build)

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

interface ReviewSeed {
  app: string
  by: string
  stage: Stage
  /** [resume, why, impact, case] — null anywhere means that dimension is unscored. */
  scores: [number | null, number | null, number | null, number | null]
  notes: string
  /** Day in October 2026; null means still a draft. */
  day: number | null
}

const reviewSeeds: ReviewSeed[] = [
  { app: 'a_001', by: 'u_m1', stage: 'coffee_chat', scores: [4, 4, 5, 4], notes: 'Genuinely curious, asked good questions about engagement scoping. Slightly nervous but recovered.', day: 2 },
  { app: 'a_001', by: 'u_m2', stage: 'group_showcase', scores: [4, null, null, null], notes: 'Resume is solid — fund experience is real. Holding off on the rest until after the group round.', day: null },
  { app: 'a_003', by: 'u_m1', stage: 'coffee_chat', scores: [null, null, null, null], notes: '', day: null },
  { app: 'a_003', by: 'u_m4', stage: 'coffee_chat', scores: [4, 4, 5, 3], notes: '900 signups in three weeks is the strongest single number in this pool. Case instinct is raw but the reasoning is sound.', day: 3 },
  { app: 'a_005', by: 'u_m1', stage: 'application', scores: [3, 3, 4, 3], notes: 'Competent, unremarkable. The six-hour automation is the only thing that stands out.', day: 1 },
  { app: 'a_005', by: 'u_m3', stage: 'application', scores: [3, null, null, null], notes: '', day: null },
  { app: 'a_008', by: 'u_m1', stage: 'coffee_chat', scores: [3, 3, 4, 4], notes: 'Strong hustle, thin on structure. Worth advancing to see how she handles the group round.', day: 3 },
  { app: 'a_008', by: 'u_m2', stage: 'coffee_chat', scores: [4, 3, 4, 4], notes: 'Running a real business while carrying 20 units is the whole application. Case answer was refreshingly concrete.', day: 3 },
  { app: 'a_002', by: 'u_m2', stage: 'final_round', scores: [5, 4, 5, 5], notes: 'Cleanest framework of the pool. Drove the math without being asked.', day: 4 },
  { app: 'a_002', by: 'u_m3', stage: 'final_round', scores: [5, 4, 4, 5], notes: 'Agree with Sofia. Only flag is whether she will talk to a client the way she talks to a whiteboard.', day: 4 },
  { app: 'a_006', by: 'u_m1', stage: 'group_showcase', scores: [3, 2, 3, 2], notes: 'Talked over two teammates and did not build on anyone else. Passing.', day: 1 },
  { app: 'a_006', by: 'u_m2', stage: 'group_showcase', scores: [4, 2, 3, 2], notes: 'Resume is better than the interview. Same read as Marcus on the group dynamic.', day: 2 },
  { app: 'a_009', by: 'u_m2', stage: 'group_showcase', scores: [5, 4, 5, 4], notes: '', day: null },
  { app: 'a_011', by: 'u_m4', stage: 'final_round', scores: [4, 4, 5, 4], notes: 'The meal-swipe project is real operating experience. Quiet in a group but says the useful thing.', day: 5 },
  { app: 'a_011', by: 'u_m5', stage: 'final_round', scores: [4, 3, 4, 4], notes: 'Agree, slightly lower on the written work. Would advance.', day: 5 },
  { app: 'a_013', by: 'u_m3', stage: 'application', scores: [2, 1, 2, 1], notes: 'No evidence of interest beyond the word "consulting." Cutting.', day: 1 },
  { app: 'a_013', by: 'u_m5', stage: 'application', scores: [2, 2, 2, 2], notes: 'Agreed.', day: 1 },
  { app: 'a_016', by: 'u_m1', stage: 'coffee_chat', scores: [5, 2, 4, 3], notes: 'Best resume in the pool by a distance and the least interest in being here. Chat confirmed it.', day: 4 },
  { app: 'a_016', by: 'u_m2', stage: 'coffee_chat', scores: [5, 2, 3, 3], notes: 'Same read. Would be a flight risk in week three.', day: 4 },
  { app: 'a_018', by: 'u_m2', stage: 'application', scores: [3, 4, 4, 3], notes: 'Interesting profile, genuinely good writing. Ops experience is real but the fit for a case-heavy quarter is a stretch.', day: 2 },
  { app: 'a_018', by: 'u_m5', stage: 'application', scores: [3, 4, 3, 2], notes: 'Wanted to advance her. Cannot get there on the case answer.', day: 2 },
  { app: 'a_019', by: 'u_m1', stage: 'application', scores: [2, 1, 2, 1], notes: 'One-line answers throughout.', day: 1 },
  { app: 'a_019', by: 'u_m3', stage: 'application', scores: [2, 2, 2, 1], notes: 'Agreed, cutting.', day: 1 },
  { app: 'a_020', by: 'u_m3', stage: 'decision', scores: [5, 5, 5, 5], notes: 'Strongest applicant in the cycle. The 50-to-31-minute number is exactly the kind of work we do.', day: 6 },
  { app: 'a_020', by: 'u_m4', stage: 'decision', scores: [5, 4, 5, 5], notes: 'Agree. Easy accept.', day: 6 },
  { app: 'a_004', by: 'u_m2', stage: 'decision', scores: [4, 5, 4, 5], notes: 'Carried the group round without dominating it. Accept.', day: 6 },
  { app: 'a_004', by: 'u_m3', stage: 'decision', scores: [4, 4, 4, 5], notes: 'Agreed.', day: 6 },
  { app: 'a_022', by: 'u_m2', stage: 'group_showcase', scores: [4, 5, 4, 5], notes: 'Best written responses of anyone still in. Reframed the case prompt instead of answering it as asked, in a good way.', day: 5 },
  { app: 'a_025', by: 'u_m3', stage: 'decision', scores: [3, 2, 3, 3], notes: 'Solid across the board, distinctive nowhere. In a smaller pool this is a yes.', day: 6 },
  { app: 'a_025', by: 'u_m5', stage: 'decision', scores: [3, 3, 3, 3], notes: 'Same. Reluctant no given class size.', day: 6 },
  { app: 'a_014', by: 'u_m2', stage: 'coffee_chat', scores: [4, 4, 4, 4], notes: 'Clear target, real internship, prepared for the chat. Advance.', day: 5 },
  { app: 'a_012', by: 'u_m1', stage: 'application', scores: [4, 4, 5, 4], notes: '61-to-84% retention is a strong number and she can explain why it moved.', day: 4 },
  { app: 'a_017', by: 'u_m4', stage: 'application', scores: [4, 3, 5, 4], notes: 'Pipeline rewrite is impressive. Written answers are terse but every sentence does work.', day: 5 },
  { app: 'a_021', by: 'u_m5', stage: 'coffee_chat', scores: [4, 4, 4, 4], notes: 'Activation lift is a real metric and he knew why it moved.', day: 6 },
]

export const reviews: Review[] = reviewSeeds.map((seed, i) => {
  // The seed's positional scores map onto whatever categories this round grades,
  // so a coffee-chat review is scored on coffee-chat categories, not resume ones.
  const ids = categoryIdsFor(seed.stage)
  const scores: Record<string, number | null> = {}
  ids.forEach((id, idx) => {
    scores[id] = seed.scores[idx] ?? null
  })

  return {
    id: `r_${String(i + 1).padStart(3, '0')}`,
    application_id: seed.app,
    reviewer_id: seed.by,
    stage: seed.stage,
    scores,
    notes: seed.notes,
    submitted_at: seed.day ? `2026-10-${String(seed.day).padStart(2, '0')}T22:00:00Z` : null,
  }
})

// ---------------------------------------------------------------------------
// Application-stage pairwise comparisons
// ---------------------------------------------------------------------------

/**
 * Small hand-seeded comparison graph for the first name-blind application
 * workflow. The real assignment generator will create these with balanced
 * reviewer overlap; for now this gives the UI and ranking API something to read.
 */
export const pairwiseComparisons: PairwiseComparison[] = [
  {
    id: 'pc_001',
    reviewer_id: 'u_m1',
    stage: 'application',
    pool: 'sophomore_plus',
    application_a_id: 'a_005',
    application_b_id: 'a_017',
    winner_application_id: 'a_017',
    reason_tags: ['resume', 'overall'],
    notes: 'The pipeline rewrite has clearer ownership and stronger technical signal.',
    submitted_at: '2026-10-01T20:00:00Z',
  },
  {
    id: 'pc_002',
    reviewer_id: 'u_m1',
    stage: 'application',
    pool: 'freshman',
    application_a_id: 'a_012',
    application_b_id: 'a_015',
    winner_application_id: null,
    reason_tags: [],
    notes: '',
    submitted_at: null,
  },
  {
    id: 'pc_003',
    reviewer_id: 'u_m2',
    stage: 'application',
    pool: 'freshman',
    application_a_id: 'a_012',
    application_b_id: 'a_018',
    winner_application_id: 'a_012',
    reason_tags: ['why_tbg', 'overall'],
    notes: 'Retention story is more measurable and easier to connect to client work.',
    submitted_at: '2026-10-01T20:12:00Z',
  },
  {
    id: 'pc_004',
    reviewer_id: 'u_m3',
    stage: 'application',
    pool: 'sophomore_plus',
    application_a_id: 'a_005',
    application_b_id: 'a_013',
    winner_application_id: 'a_005',
    reason_tags: ['resume', 'why_consulting'],
    notes: 'Automation project gives a real work sample; the other application is too generic.',
    submitted_at: '2026-10-01T20:25:00Z',
  },
  {
    id: 'pc_005',
    reviewer_id: 'u_m4',
    stage: 'application',
    pool: 'sophomore_plus',
    application_a_id: 'a_017',
    application_b_id: 'a_023',
    winner_application_id: null,
    reason_tags: [],
    notes: '',
    submitted_at: null,
  },
  {
    id: 'pc_006',
    reviewer_id: 'u_m5',
    stage: 'application',
    pool: 'freshman',
    application_a_id: 'a_015',
    application_b_id: 'a_018',
    winner_application_id: 'a_015',
    reason_tags: ['resume', 'overall'],
    notes: 'Freelance work shows client management and concrete business judgment.',
    submitted_at: '2026-10-01T20:40:00Z',
  },
]

export const interviewSlots: InterviewSlot[] = [
  { id: 's_01', application_id: 'a_001', stage: 'coffee_chat', scheduled_at: '2026-10-02T21:00:00Z', location: 'Kerckhoff Coffee House', interviewer_names: ['Marcus Webb'] },
  { id: 's_02', application_id: 'a_001', stage: 'group_showcase', scheduled_at: '2026-10-08T01:00:00Z', location: 'Anderson B301', interviewer_names: ['Sofia Alvarez', 'Danny Kwon'] },
  { id: 's_03', application_id: 'a_002', stage: 'final_round', scheduled_at: '2026-10-11T23:30:00Z', location: 'Anderson C204', interviewer_names: ['Priya Raman'] },
  { id: 's_04', application_id: 'a_003', stage: 'coffee_chat', scheduled_at: '2026-10-06T19:00:00Z', location: 'Northern Lights', interviewer_names: ['Marcus Webb'] },
  { id: 's_05', application_id: 'a_022', stage: 'group_showcase', scheduled_at: '2026-10-08T01:00:00Z', location: 'Anderson B301', interviewer_names: ['Sofia Alvarez', 'Imani Clarke'] },
  { id: 's_06', application_id: 'a_011', stage: 'final_round', scheduled_at: '2026-10-12T00:30:00Z', location: 'Anderson C204', interviewer_names: ['Theo Brandt'] },
]

/**
 * Cycle-level metadata. `current_stage` is the round the club as a whole is
 * running right now — distinct from any individual applicant's stage.
 */
export const currentCycle: Cycle = {
  name: 'Fall 2026 Recruitment',
  current_stage: 'group_showcase',
  applications_open_at: '2026-09-15T07:00:00Z',
  applications_close_at: '2026-09-30T06:59:00Z',
  round_started_at: '2026-10-06T07:00:00Z',
  round_ends_at: '2026-10-09T06:59:00Z',
  decisions_release_at: '2026-10-14T06:59:00Z',
  target_class_size: 12,
}

export const FIRST_GEN_LABEL_ORDER: FirstGen[] = ['yes', 'no', 'undisclosed']
export const SCHOOL_ORDER: School[] = [
  'letters_science',
  'engineering',
  'arts_architecture',
  'music',
  'theater_film',
  'nursing',
]
