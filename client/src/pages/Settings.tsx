import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Card, SectionHeading } from '../components/ui'
import { inputClass, labelClass } from '../components/formClasses'
import { useSession } from '../context/SessionContext'
import { updateOwnName } from '../api/team'
import { invalidateStaff } from '../lib/queries'
import { getSignedAvatarUrl, removeOwnAvatar, uploadOwnAvatar } from '../lib/avatars'
import { IMAGE_ACCEPT } from '../lib/imageUploads'
import { ROLE_LABELS } from '../types'

/**
 * Account settings for staff.
 *
 * Exists because names used to be write-once: an admin typed one into the invite
 * form, the signup trigger split it into first/last, and nothing in the app could
 * change it afterwards. Only the name is editable here — `email` is the key the
 * staff allowlist joins on, so it stays with admins.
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
  const photoInput = useRef<HTMLInputElement>(null)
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
    // The staff directory is cached for minutes, not seconds (lib/queries.ts),
    // so it would otherwise show the old name for a while.
    void invalidateStaff(queryClient)
    setBusy(false)
    setSaved(true)
  }

  const preview = [trimmedFirst, trimmedLast].filter(Boolean).join(' ')

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <SectionHeading title="Settings" subtitle="Your awesomesauce account details!" />

      <Card className="px-7 py-7">
        <form onSubmit={submit} className="space-y-6">
          <div className="flex items-center gap-5">
            {/* The picture is an upload control too: a <label> around a hidden file
                input, so a click opens the picker and the keyboard still lands on it. */}
            <label className="group relative inline-flex h-20 w-20 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full bg-bruin-100 text-2xl font-semibold text-bruin-700 focus-within:ring-2 focus-within:ring-bruin-500">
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
                className={`absolute inset-0 flex items-center justify-center bg-black/60 text-xs font-medium text-white transition-opacity ${
                  photoBusy ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
                }`}
              >
                {photoBusy ? 'Working…' : avatarUrl ? 'Change' : 'Add photo'}
              </span>
              <input
                ref={photoInput}
                type="file"
                accept={IMAGE_ACCEPT}
                onChange={choosePhoto}
                disabled={photoBusy}
                aria-label={avatarUrl ? 'Change your profile photo' : 'Upload a profile photo'}
                className="sr-only"
              />
            </label>
            <div className="min-w-0">
              <h2 className="text-xl font-semibold wrap-anywhere text-slate-900">{preview || user.full_name}</h2>
              <p className="text-sm text-slate-600">{ROLE_LABELS[role]}</p>
              <div className="mt-1 -ml-4 flex flex-wrap">
                <Button type="button" variant="ghost" size="sm" tabIndex={-1} onClick={() => photoInput.current?.click()} disabled={photoBusy}>
                  {avatarUrl ? 'Change photo' : 'Add photo'}
                </Button>
                {avatarUrl && (
                  <Button type="button" variant="ghost" size="sm" onClick={clearPhoto} disabled={photoBusy}>
                    Remove photo
                  </Button>
                )}
              </div>
              <p className="text-sm text-slate-600">JPG, PNG or WEBP, up to 5 MB</p>
              {photoError && (
                <p className="mt-1 text-sm text-danger-fg" role="alert">
                  {photoError}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <label className={labelClass}>
              First name
              <input
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                maxLength={100}
                className={inputClass}
              />
            </label>
            {/* A blank surname is a supported choice: some people go by one name. */}
            <label className={labelClass}>
              Last name (optional)
              <input value={lastName} onChange={(e) => setLastName(e.target.value)} maxLength={100} className={inputClass} />
            </label>
          </div>

          <div>
            <p className={labelClass}>Email</p>
            <p className="mt-1 text-base wrap-anywhere text-slate-900">{user.email}</p>
            <p className="mt-1 text-sm text-slate-600">
              This is how you sign in. Ask an admin if it needs to change (lowkey gonna be a pain).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy || !trimmedFirst || unchanged}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
            {saved && !error && (
              <span className="text-sm text-success-fg" role="status">
                Name updated.
              </span>
            )}
            {error && (
              <span className="text-sm text-danger-fg" role="alert">
                {error}
              </span>
            )}
          </div>
        </form>
      </Card>
    </div>
  )
}
