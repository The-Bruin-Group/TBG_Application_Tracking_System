import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Card, SectionHeading } from '../components/ui'
import { useSession } from '../context/SessionContext'
import { updateOwnName } from '../api/team'
import { invalidateStaff } from '../lib/queries'
import { getSignedAvatarUrl, removeOwnAvatar, uploadOwnAvatar } from '../lib/avatars'
import { IMAGE_ACCEPT } from '../lib/imageUploads'

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  member: 'Club member',
  applicant: 'Applicant',
}

/**
 * Account settings for staff.
 *
 * Exists because names used to be write-once: an admin typed one into the invite
 * form, the signup trigger split it into first/last, and nothing in the app could
 * change it afterwards. Only the name is editable here — `email` is the key the
 * staff allowlist joins on, and `ucla_uid` is what ties an account to its
 * application row, so both stay with admins.
 */
export default function Settings() {
  const { user, role, refreshProfile } = useSession()
  const queryClient = useQueryClient()

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  // The bucket is private, so the stored path has to be signed before it can be
  // rendered. Null just means initials, which Avatar already handles.
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)

  // The profile arrives asynchronously, so seed the fields once it lands.
  useEffect(() => {
    setFirstName(user?.first_name ?? '')
    setLastName(user?.last_name ?? '')
  }, [user?.first_name, user?.last_name])

  useEffect(() => {
    let active = true
    getSignedAvatarUrl(user?.avatar_path).then((url) => {
      if (active) setAvatarUrl(url)
    })
    return () => {
      active = false
    }
  }, [user?.avatar_path])

  async function choosePhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Reset the input so picking the same file twice still fires a change.
    event.target.value = ''
    if (!file || !user) return

    setPhotoBusy(true)
    setPhotoError(null)
    const { error } = await uploadOwnAvatar(user.id, file)
    if (error) setPhotoError(error)
    else await refreshProfile()
    setPhotoBusy(false)
  }

  async function clearPhoto() {
    if (!user) return
    setPhotoBusy(true)
    setPhotoError(null)
    const { error } = await removeOwnAvatar(user.id)
    if (error) setPhotoError(error)
    else await refreshProfile()
    setPhotoBusy(false)
  }

  if (!user || !role) return null

  const trimmedFirst = firstName.trim()
  const trimmedLast = lastName.trim()
  const unchanged =
    trimmedFirst === (user.first_name ?? '') && trimmedLast === (user.last_name ?? '')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setSaved(false)

    const { error } = await updateOwnName(trimmedFirst, trimmedLast)
    if (error) {
      setError(error)
      setBusy(false)
      return
    }

    // Pull the row back so the header, avatar and roster reflect the new name
    // without a reload.
    await refreshProfile()
    // The staff directory and team lists are cached for minutes, not seconds
    // (lib/queries.ts), so they would otherwise show the old name for a while.
    void invalidateStaff(queryClient)
    setBusy(false)
    setSaved(true)
  }

  const field =
    'w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500'

  const preview = [trimmedFirst, trimmedLast].filter(Boolean).join(' ')

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <SectionHeading
        title="Settings"
        subtitle="Your awesomesauce account details!"
      />

      <Card>
        <form onSubmit={submit} className="space-y-5 p-5 sm:p-6">
          {/* The picture itself is the upload control. It is a <label> wrapping
              an offscreen file input rather than a button, so a click anywhere
              on the image opens the picker while keyboard focus still lands on
              a real input — focus-within paints the ring and the hint. */}
          <div className="flex flex-col items-center gap-3 text-center">
            <label
              className="group relative inline-flex h-24 w-24 cursor-pointer items-center justify-center overflow-hidden rounded-full bg-bruin-100 text-2xl font-semibold text-bruin-700 ring-1 ring-slate-200 transition focus-within:ring-2 focus-within:ring-bruin-500 hover:ring-bruin-300"
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
              ) : (
                (preview || user.full_name)
                  .split(' ')
                  .map((part) => part[0])
                  .slice(0, 2)
                  .join('')
                  .toUpperCase()
              )}

              <span
                className={`absolute inset-0 flex items-center justify-center bg-slate-900/55 text-[11px] font-medium text-white transition-opacity ${
                  photoBusy
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                }`}
              >
                {photoBusy ? 'Working…' : avatarUrl ? 'Change' : 'Add photo'}
              </span>

              <input
                type="file"
                accept={IMAGE_ACCEPT}
                onChange={choosePhoto}
                disabled={photoBusy}
                aria-label={avatarUrl ? 'Change your profile photo' : 'Upload a profile photo'}
                className="sr-only"
              />
            </label>

            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-800">
                {preview || user.full_name}
              </p>
              <p className="truncate text-xs text-slate-500">
                {user.email} · {ROLE_LABELS[role] ?? role}
              </p>
            </div>

            <div className="flex flex-col items-center gap-1">
              <p className="text-xs text-slate-400">
                Click the picture to upload · JPG, PNG, or WEBP · up to 5MB
              </p>
              {avatarUrl && (
                <button
                  type="button"
                  onClick={clearPhoto}
                  disabled={photoBusy}
                  className="text-sm text-slate-500 hover:text-slate-800 disabled:opacity-50"
                >
                  Remove photo
                </button>
              )}
              {photoError && (
                <p className="text-sm text-danger-fg" role="alert">
                  {photoError}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-600">First name</span>
              <input
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                maxLength={100}
                className={field}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-600">
                Last name <span className="text-slate-400">(optional)</span>
              </span>
              <input
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                maxLength={100}
                className={field}
              />
            </label>
          </div>

          {/* Leaving the surname blank is a supported choice, not an oversight —
              the old signup path quietly duplicated single names instead. */}
          <p className="text-xs text-slate-500">
            Leave the last name empty if you go by a single name.
          </p>

          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy || !trimmedFirst || unchanged}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
            {saved && !error && (
              <span className="text-sm text-emerald-700" role="status">
                Name updated.
              </span>
            )}
          </div>

          {error && (
            <p className="text-sm text-danger-fg" role="alert">
              {error}
            </p>
          )}
        </form>
      </Card>

      <Card>
        <div className="space-y-2 p-5 text-sm text-slate-600 sm:p-6">
          <h3 className="font-semibold text-slate-800">Email and UCLA ID</h3>
          <p>
            Your email is how staff access is granted. For applicants your UCLA ID links you to your
            application. Ask an admin if either needs to change (Lowkey don't that gonna be a pain).
          </p>
        </div>
      </Card>
    </div>
  )
}
