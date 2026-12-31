import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'

/** Files to try on the upload boxes, good and bad. Made here because one is 11 MB. */
export async function writeFixtures(dir = 'qa/fixtures') {
  mkdirSync(dir, { recursive: true })
  const resume = readFileSync('qa/season/resumes/01.pdf')
  const files: Record<string, Buffer> = {
    'resume.pdf': resume,
    'resume_name_blocked.pdf': readFileSync('qa/season/blocked/01.pdf'),
    'headshot.jpg': readFileSync('qa/season/headshots/01.jpg'),
    'headshot.png': await sharp({ create: { width: 600, height: 600, channels: 3, background: '#d2a57a' } }).png().toBuffer(),
    'iphone_photo.heic': Buffer.from('not a real heic'),
    'resume.docx': Buffer.from('not a pdf'),
    'fake_pdf_really_text.pdf': Buffer.from('plain text renamed to .pdf'),
    'empty.pdf': Buffer.alloc(0),
    'too_big_11mb.pdf': Buffer.concat([resume, Buffer.alloc(11 * 1024 * 1024)]),
    'A very long résumé file name — final FINAL v12 (copy) for The Bruin Group fall application 2026.pdf': resume,
  }
  for (const [name, body] of Object.entries(files)) writeFileSync(`${dir}/${name}`, body)
}
