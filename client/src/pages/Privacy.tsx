import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import LogoMark from '../components/LogoMark'
import { Card, linkClass } from '../components/ui'

/**
 * The privacy policy, open to everyone, signed in or not.
 *
 * It describes what the app does, so it changes with the app: a new form field,
 * a new outside service, or a change to who sees what belongs here too, with a
 * new date. Cloudflare's analytics and bot check are switched on in its
 * dashboard, not in this repository.
 */
const LAST_UPDATED = 'December 31, 2026'
const CONTACT = 'thebruingroup@gmail.com'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  )
}

const List = ({ children }: { children: ReactNode }) => <ul className="list-disc space-y-2 pl-5">{children}</ul>

const B = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-slate-900">{children}</strong>

export default function Privacy() {
  useEffect(() => {
    const before = document.title
    document.title = 'Privacy Policy | The Bruin Group'
    return () => {
      document.title = before
    }
  }, [])

  return (
    <main className="min-h-screen bg-page px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <Link to="/" className="inline-flex min-h-11 items-center gap-3">
          <LogoMark className="h-11 w-11" />
          <span className="text-sm font-medium text-bruin-800 underline underline-offset-2">Back to the application portal</span>
        </Link>

        <h1 className="mt-6 text-2xl font-semibold tracking-tight text-slate-900">Privacy policy</h1>
        <p className="mt-1 text-sm text-slate-600">Last updated {LAST_UPDATED}</p>

        <Card className="mt-6 space-y-8 px-5 py-6 text-base text-slate-700 sm:px-7">
          <Section title="Who this covers">
            <p>
              This policy covers everyone who uses The Bruin Group’s application portal: people who create an account or
              apply, and the members and admins who run recruitment. It explains what we collect, why, who sees it, and
              what you can do about it.
            </p>
            <p>
              The Bruin Group is a student organization at UCLA. The Bruin Group is responsible for this portal; it is not
              operated by UCLA. This policy does not cover UCLA’s own websites or services.
            </p>
          </Section>

          <Section title="What we collect">
            <List>
              <li>
                <B>Your account:</B> your name, email address and password.
              </li>
              <li>
                <B>Your application:</B> your contact details, year, graduation year, major, minor and GPA, your answers to
                our questions, your resumes and your headshot. The form shows everything it asks for. Files you upload
                are saved right away, even if you haven’t submitted yet.
              </li>
              <li>
                <B>Your time in recruitment:</B> the sessions and interviews you sign up for, your groups, whether you
                attended, and your reason for withdrawing if you give one.
              </li>
              <li>
                <B>What our team writes:</B> scores, comparisons, votes, notes and decisions about your application.
              </li>
              <li>
                <B>Technical information:</B> your IP address, browser, the pages you load and when, and any errors.
              </li>
              <li>
                <B>If you’re a member or admin:</B> your profile photo if you add one, and the reviews and other work you do
                here.
              </li>
            </List>
            <p>
              Some older applications also came from a Google Form, and some older accounts include a UCLA ID number. We no
              longer use that form or ask for that number.
            </p>
          </Section>

          <Section title="How we use it">
            <p>
              We use it to run recruitment: to consider your application, decide who moves forward, schedule events and
              interviews, and contact you about them. We also use it to keep the portal working and secure, and to improve
              how we recruit.
            </p>
            <p>We don’t sell your information, and we don’t use it or share it for advertising.</p>
          </Section>

          <Section title="Who can see it">
            <List>
              <li>
                <B>Members of The Bruin Group</B> who help with recruitment can see your name, email, headshot, application
                answers, academic details and resume. They can’t see your phone number here.
              </li>
              <li>
                <B>Admins</B> can see everything in your application, including your phone number and what our team has
                written. They can download lists of applicants to run recruitment.
              </li>
              <li>
                <B>Other applicants</B> can’t see your application.
              </li>
            </List>
            <p>
              We may also share information if the law requires it, or to protect someone’s safety or the security of the
              portal.
            </p>
          </Section>

          <Section title="Services we rely on">
            <p>These companies handle some information so the portal can work:</p>
            <List>
              <li>
                <B>Supabase</B> stores accounts, applications and files, and handles signing in.
              </li>
              <li>
                <B>Cloudflare</B> runs the site, protects it from bots and attacks, keeps request logs, and measures visits
                and page speed.
              </li>
              <li>
                <B>Resend</B> delivers our emails, so it receives your email address and what the email says.
              </li>
              <li>
                <B>Google</B> provides the site’s fonts, so it receives your IP address when a page loads. It also provides
                our email inbox, and the YouTube videos on the help page for members and admins.
              </li>
            </List>
            <p>
              Our database is in the United States. If you use the portal from another country, your information will be
              sent there. Each company handles information under its own privacy policy.
            </p>
          </Section>

          <Section title="Cookies and browser storage">
            <p>
              We don’t use advertising cookies. We save a few things in your browser: your sign-in, your light or dark
              setting, some display choices, and application answers you haven’t submitted. Unsubmitted answers are erased
              when you submit or sign out. On a shared computer, sign out when you’re done.
            </p>
            <p>
              Cloudflare may set a cookie to tell people from bots. Its visit measurements don’t use cookies. We don’t track
              you across other websites, so the site does not change when your browser sends a “Do Not Track” signal.
            </p>
          </Section>

          <Section title="How long we keep it">
            <p>
              We don’t delete applications automatically when recruitment ends or when you withdraw. We keep them until you
              delete your account, you ask us to delete them, or we remove them ourselves.
            </p>
          </Section>

          <Section title="Your choices">
            <List>
              <li>
                <B>See or correct it:</B> your status page has your contact details, and you can edit your application until
                the deadline. For anything else, email us.
              </li>
              <li>
                <B>Withdraw:</B> you can withdraw from your status page. This ends your consideration but doesn’t delete your
                application.
              </li>
              <li>
                <B>Delete it:</B> choose “Delete account” on your status page. This permanently deletes your account,
                applications and answers, your uploaded files, and the reviews linked to your application. Members and
                admins can email us to ask for their account to be deleted.
              </li>
            </List>
            <p>
              Some copies can remain after you delete your account: backups, lists an admin already downloaded, emails
              already sent, and notes written about a whole group. You can email us to ask about these.
            </p>
            <p>
              You can ask for a copy of your information, a correction or a deletion wherever you live. We may first check
              that the request really comes from you.
            </p>
          </Section>

          <Section title="Security">
            <p>
              The portal uses encrypted connections, keeps uploaded files private, and limits what each person can see by
              their role. No system is perfectly secure. If a breach affects your information, we will notify you as the law
              requires.
            </p>
          </Section>

          <Section title="Children">
            <p>
              The portal is for college students and is not meant for children under 13. If you think a child has given us
              information, email us and we will delete it.
            </p>
          </Section>

          <Section title="Changes to this policy">
            <p>
              If we change this policy, we will post the new version here and update the date at the top. If a change
              significantly affects how we use information we already have, we will also email the people it affects.
            </p>
          </Section>

          <Section title="Contact us">
            <p>
              Questions or requests:{' '}
              <a href={`mailto:${CONTACT}`} className={`${linkClass} wrap-anywhere`}>
                {CONTACT}
              </a>
            </p>
          </Section>
        </Card>
      </div>
    </main>
  )
}
