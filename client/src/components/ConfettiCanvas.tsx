import { useEffect, useRef } from 'react'

export interface ConfettiCanvasProps {
  durationMs?: number
  particleCount?: number
  onComplete?: () => void
}

// Strictly UCLA Gold and UCLA Blue shades
const BRUIN_COLORS = [
  '#FFD100', // UCLA Gold
  '#2774AE', // UCLA Blue
  '#FFB81C', // Deep Gold / Amber
  '#005587', // Darker UCLA Blue
  '#FFE87C', // Light Gold
  '#3B82F6', // Vibrant Sky Blue
  '#1E3A8A', // Deep Navy Blue
  '#F59E0B', // Warm Amber Gold
]

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  width: number
  height: number
  color: string
  rotation: number
  rotationSpeed: number
  shape: 'rect' | 'circle'
  opacity: number
}

export default function ConfettiCanvas({
  durationMs = 1600,
  particleCount = 80,
  onComplete,
}: ConfettiCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = (canvas.width = window.innerWidth)
    let height = (canvas.height = window.innerHeight)

    const handleResize = () => {
      if (!canvas) return
      width = canvas.width = window.innerWidth
      height = canvas.height = window.innerHeight
    }
    window.addEventListener('resize', handleResize)

    // Spawn confetti particles originating from the center-bottom / mid-screen
    const startX = width / 2
    const startY = height * 0.55

    const particles: Particle[] = []
    for (let i = 0; i < particleCount; i++) {
      const angle = (Math.random() * Math.PI) / 1.1 + Math.PI * 0.05 // Upward spread arc
      const speed = Math.random() * 14 + 10
      particles.push({
        x: startX + (Math.random() - 0.5) * 200,
        y: startY + (Math.random() - 0.5) * 80,
        vx: Math.cos(angle) * speed * (Math.random() > 0.5 ? 1 : -1),
        vy: -Math.sin(angle) * speed,
        width: Math.random() * 10 + 6,
        height: Math.random() * 8 + 5,
        color: BRUIN_COLORS[Math.floor(Math.random() * BRUIN_COLORS.length)],
        rotation: Math.random() * 360,
        rotationSpeed: (Math.random() - 0.5) * 12,
        shape: Math.random() > 0.35 ? 'rect' : 'circle',
        opacity: 1,
      })
    }

    const startTime = performance.now()
    let animationFrameId: number

    const render = (now: number) => {
      const elapsed = now - startTime
      const progress = Math.min(1, elapsed / durationMs)

      ctx.clearRect(0, 0, width, height)

      // Fade out near the end of the duration
      const globalAlpha = progress > 0.75 ? 1 - (progress - 0.75) / 0.25 : 1

      for (const p of particles) {
        // Physics update
        p.x += p.vx
        p.y += p.vy
        p.vy += 0.38 // Gravity
        p.vx *= 0.985 // Air drag
        p.rotation += p.rotationSpeed

        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate((p.rotation * Math.PI) / 180)
        ctx.globalAlpha = p.opacity * globalAlpha
        ctx.fillStyle = p.color

        if (p.shape === 'rect') {
          ctx.fillRect(-p.width / 2, -p.height / 2, p.width, p.height)
        } else {
          ctx.beginPath()
          ctx.arc(0, 0, p.width / 2.5, 0, Math.PI * 2)
          ctx.fill()
        }

        ctx.restore()
      }

      if (progress < 1) {
        animationFrameId = requestAnimationFrame(render)
      } else {
        ctx.clearRect(0, 0, width, height)
        onComplete?.()
      }
    }

    animationFrameId = requestAnimationFrame(render)

    return () => {
      window.removeEventListener('resize', handleResize)
      cancelAnimationFrame(animationFrameId)
    }
  }, [durationMs, particleCount, onComplete])

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
      aria-hidden="true"
    />
  )
}
