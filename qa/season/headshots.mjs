// Draws a simple portrait for each applicant: a different color each, no real faces.
import { readFileSync, mkdirSync } from 'node:fs'
import sharp from 'sharp'

const here = import.meta.dirname
mkdirSync(`${here}/headshots`, { recursive: true })
const people = JSON.parse(readFileSync(`${here}/applicants.json`, 'utf8'))
await Promise.all(people.map(({ id }, i) => {
  const hue = (i * 47) % 360
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600">
    <rect width="480" height="600" fill="hsl(${hue},45%,78%)"/>
    <ellipse cx="240" cy="610" rx="190" ry="190" fill="hsl(${hue},40%,35%)"/>
    <circle cx="240" cy="260" r="${105 + (i % 4) * 6}" fill="hsl(${(20 + i * 5) % 45},45%,${45 + (i % 5) * 8}%)"/>
  </svg>`)).jpeg({ quality: 80 }).toFile(`${here}/headshots/${id}.jpg`)
}))
