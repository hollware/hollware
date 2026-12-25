export const MARK_PATH =
  'M109.3 17.8c-7.4 7.2-10.8 18-8.4 26.9 1.4 5.2 7.6 13.1 13.3 17 25.5 17.3 35.6 26.4 44.6 40.3 8.9 13.8 14.9 35.1 13.7 48.5-2.1 22.1-9.5 38.7-23.9 53.1-10.8 10.7-22.3 17.5-35.7 20.9-8.7 2.3-8.9 1.9-1.4-3.1 8.1-5.2 12.3-9.1 17-15.4 5.4-7.4 8.4-16.6 4.2-13.2-3 2.5-15 8.2-17.2 8.2-1.3 0-3.8 1.5-5.8 3.5-4.4 4.4-6.3 4.4-8.1 0-.5-1.17-1-2.33-1.5-3.5-2.97 0-5.93 0-8.9 0-2.93 0-5.87 0-8.8 0-.57 1.17-1.13 2.33-1.7 3.5-.9 1.9-2.2 3.5-2.8 3.5-.7 0-2.9-1.8-4.9-4-2.1-2.3-4.6-4-5.9-4-3 0-14.1-4.7-16.7-7.1-2.8-2.6-3.7-2.4-2.9 .8 2.3 9.5 14.4 22.5 26.8 29 4.5 2.3 1.8 2.8-5 .8-24.4-7.1-45.8-28.3-51.7-51.2-2-7.5-2-21-.2-28 3.2-11.8 14.6-27 24.7-32.9 3-1.7 9.2-5.3 13.8-8 4.5-2.7 9.9-6.4 11.8-8.3 1.2-1.17 2.4-2.33 3.6-3.5-.23 1.6-.47 3.2-.7 4.8-.4 2.6-1.9 7.7-3.2 11.4-6.8 17.9-3 30 10.9 34.7 4 1.3 4.9 1.3 8.3-.1 2.2-.9 5.8-3.4 8.2-5.7 7.3-7.1 8.9-17.3 5.2-33.2-2.6-10.9-7.2-20-15.4-30-8.1-9.8-10.1-15.2-9.3-24.2 1.3-13.5 14-27.6 30.1-33.3 7.6-2.7 8.3-2.4 3.9 1.8zM137.2 151.8c-5.9 9.1-12.8 15-28 24.1-8.3 5-8.9 5.6-7.1 7.8 4.1 4.9 18.9 7.3 27.1 4.4 9-3 15.8-13.9 15.8-25.1 0-4.9-2.4-14.5-3.9-15.5-.5-.2-2.3 1.6-3.9 4.3zM41.2 155.2c-2.6 7.5-2.7 9.7-.6 16.7 2.6 8.9 10.9 16.2 20.2 17.7 8.3 1.3 20.2-3.3 20.2-7.9 0-.7-1.7-2.1-3.7-3.1-8.7-4.1-22.5-14.8-26.9-20.8-2.4-3.3-4.4-6.6-4.4-7.4 0-.8-.6-1.4-1.3-1.4-.7 0-2.3 2.8-3.5 6.2z'

export const MARK_WIDTH = 204
export const MARK_HEIGHT = 243

export function eyePaths(path: string = MARK_PATH): readonly [string, string] {
  const parts = path.split(/(?=M)/).map((part) => part.trim())
  const right = parts[1]
  const left = parts[2]
  if (right === undefined || left === undefined) throw new Error('the mark has no eyes')
  return [left, right]
}

export interface Ember {
  homeX: number
  homeY: number
  x: number
  y: number
  vx: number
  vy: number
  size: number
  heat: number
  phase: number
}

export interface Point {
  readonly x: number
  readonly y: number
}

export function embersOf(points: readonly Point[], random: () => number): Ember[] {
  return points.map((point) => ({
    homeX: point.x,
    homeY: point.y,
    x: point.x + (random() - 0.5) * 40,
    y: point.y + (random() - 0.5) * 40,
    vx: 0,
    vy: 0,
    size: 1.1 + random() * 1.5,
    heat: random(),
    phase: random() * Math.PI * 2,
  }))
}

export interface Pull {
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly strength: number
}

export function stepEmber(ember: Ember, pull: Pull | null, spring = 0.055, damping = 0.86): void {
  ember.vx += (ember.homeX - ember.x) * spring
  ember.vy += (ember.homeY - ember.y) * spring
  if (pull !== null) {
    const dx = ember.x - pull.x
    const dy = ember.y - pull.y
    const distance = Math.hypot(dx, dy)
    if (distance > 0 && distance < pull.radius) {
      const push = (1 - distance / pull.radius) * pull.strength
      ember.vx += (dx / distance) * push
      ember.vy += (dy / distance) * push
    }
  }
  ember.vx *= damping
  ember.vy *= damping
  ember.x += ember.vx
  ember.y += ember.vy
}

export type Tint = readonly [number, number, number] | null

export const TINTS = {
  alarm: [229, 72, 77],
  cloud: [243, 128, 32],
  cloudLight: [251, 173, 65],
} as const

export function emberColor(
  heat: number,
  glow: number,
  strength = 1,
  tint: Tint = null,
  amount = 0,
): string {
  const hot = Math.min(1, Math.max(0, heat * 0.7 + glow * 0.3))
  const mix = (from: number, to: number) => Math.round(from + (to - from) * amount)
  const red = tint === null ? 246 : mix(246, tint[0])
  const green =
    tint === null ? Math.round(120 + hot * 110) : mix(Math.round(120 + hot * 110), tint[1])
  const blue = tint === null ? Math.round(40 + hot * 120) : mix(Math.round(40 + hot * 120), tint[2])
  const alpha = ((0.6 + hot * 0.4) * strength).toFixed(3)
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

export function hop(from: number, to: number, progress: number): number {
  const eased = progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2
  return from + (to - from) * eased
}

export function arc(progress: number, height: number): number {
  return Math.sin(Math.PI * Math.min(1, Math.max(0, progress))) * height
}

export type Shape = 'flame' | 'check' | 'cloudflare'

export interface Beat {
  readonly shape: Shape
  readonly step: number
  readonly tint: 'alarm' | 'cloud' | null
  readonly shake: boolean
  readonly glyphs: boolean
  readonly sparks: boolean
}

const CALM: Beat = {
  shape: 'flame',
  step: 0,
  tint: null,
  shake: false,
  glyphs: false,
  sparks: false,
}

function alternate(seconds: number, flame: number, shape: number): boolean {
  return seconds % (flame + shape) >= flame
}

export function beatOf(section: string, seconds: number): Beat {
  switch (section) {
    case 'agents':
      return { ...CALM, glyphs: true }
    case 'cms':
      return { ...CALM, step: Math.floor(seconds / 0.9) }
    case 'contracts': {
      const fixed = Math.floor(seconds / 2.6) % 2 === 1
      return fixed
        ? { ...CALM, shape: 'check', step: 1 }
        : { ...CALM, tint: 'alarm', shake: true, sparks: true }
    }
    case 'admin': {
      const press = seconds % 3.6 >= 2.4
      return { ...CALM, step: press ? 1 : 0, sparks: press }
    }
    case 'cloudflare':
      return {
        ...CALM,
        shape: alternate(seconds, 1.2, 2.8) ? 'cloudflare' : 'flame',
        tint: 'cloud',
        sparks: true,
      }
    case 'faq':
      return { ...CALM, step: Math.floor(seconds / 2.8) }
    case 'cta':
      return { ...CALM, glyphs: true }
    default:
      return CALM
  }
}

export function flicker(px: number, py: number, phase: number, seconds: number): Point {
  const height = Math.max(0, 1 - py / MARK_HEIGHT) ** 1.6
  return {
    x: Math.sin(seconds * 3.1 + py * 0.09 + phase * 4) * 6 * height,
    y: -Math.abs(Math.sin(seconds * 2.3 + px * 0.05 + phase * 3)) * 9 * height,
  }
}
