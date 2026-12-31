import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  APP_AFFILIATE,
  APP_B2B,
  APP_BACKTEST,
  APP_CLAIM,
  APP_EXIT_LIQUIDATION,
  APP_EXIT_SWAP,
  APP_EXIT_VOTE,
  APP_HOME,
} from '@landing/config'
import { TEAM } from '@landing/constants/team'
import { INTEGRATED_PARTNERS } from '@landing/constants/partners'
import { Button } from '@landing/components/ui/Button'
import logo from '@landing/assets/logo.png'
import grindurusPixel from '@landing/assets/grindurus-pixel.svg'
import ethSvg from '@landing/assets/token-eth.svg'
import solSvg from '@landing/assets/token-sol.svg'
import btcSvg from '@landing/assets/token-btc.svg'
import usdcSvg from '@landing/assets/token-usdc.svg'
import usdtSvg from '@landing/assets/token-usdt.svg'
import { LandingDigestStats } from './LandingDigestStats'
import { grinderArtSeed, grinderNftDataUri } from '@landing/lib/grinderArt'
import './LandingDigest.css'

const HERO_GRINDER_SRCS = [0, 1, 2, 3, 0, 1].map((i) =>
  grinderNftDataUri(grinderArtSeed(`landing.hero.grinder:${i}`)),
)
const PRODUCT_GRINDER_SRC = grinderNftDataUri(grinderArtSeed('landing.stats.grinder'))
const VAULT_GRINDERS = [0, 1, 2].map((i) =>
  grinderNftDataUri(grinderArtSeed(`landing.vault.grinder:${i}`)),
)

function heroRectPoint(progress: number, left: number, top: number, right: number, bottom: number) {
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  const peri = 2 * (width + height) || 1
  let dist = (((progress % 1) + 1) % 1) * peri
  if (dist <= width) return { x: left + dist, y: top, dist, peri, width, height }
  dist -= width
  if (dist <= height) return { x: right, y: top + dist, dist: width + dist, peri, width, height }
  dist -= height
  if (dist <= width) return { x: right - dist, y: bottom, dist: width + height + dist, peri, width, height }
  dist -= width
  return { x: left, y: bottom - dist, dist: 2 * width + height + dist, peri, width, height }
}

function smoothHeroGrinderTurn(dist: number, width: number, height: number, peri: number, snap: boolean) {
  const span = snap ? 0 : Math.min(40, Math.max(18, Math.min(width, height) * 0.35))
  const wrapped = ((dist % peri) + peri) % peri
  const delta = (at: number) => {
    let d = wrapped - at
    if (d > peri / 2) d -= peri
    if (d < -peri / 2) d += peri
    return d
  }
  const ease = (t: number) => {
    const x = Math.min(1, Math.max(0, t))
    return x * x * (3 - 2 * x)
  }
  if (span > 0) {
    const toBottomRight = delta(width + height)
    if (Math.abs(toBottomRight) <= span) return ease((toBottomRight + span) / (2 * span)) * 180
    const toTopLeft = delta(0)
    if (Math.abs(toTopLeft) <= span) return 180 - ease((toTopLeft + span) / (2 * span)) * 180
  }
  return wrapped >= width + height ? 180 : 0
}

function HeroGrinderOrbit({ children }: { children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const sprites = [...wrap.querySelectorAll<HTMLImageElement>('[data-hero-grinder]')]
    const count = sprites.length
    const duration = 96000
    const fadeMs = 650
    let raf = 0
    let hovering = false
    let elapsed = 0
    let lastNow = 0
    let speed = 0

    const place = () => {
      const size = sprites[0]?.offsetWidth || 38
      const inset = size / 2 + 4
      const left = inset
      const top = inset
      const right = wrap.clientWidth - inset
      const bottom = wrap.clientHeight - inset
      const progress = reduce ? 0 : (elapsed / duration) % 1

      sprites.forEach((el, index) => {
        const p = (progress + index / count) % 1
        const point = heroRectPoint(p, left, top, right, bottom)
        const turn = smoothHeroGrinderTurn(point.dist, point.width, point.height, point.peri, reduce)
        el.style.transform = `translate(${point.x - size / 2}px, ${point.y - size / 2}px) perspective(240px) rotateY(${turn}deg)`
      })
    }

    const tick = (now: number) => {
      if (reduce) return
      const dt = now - lastNow
      lastNow = now
      const target = hovering ? 1 : 0
      if (speed < target) speed = Math.min(target, speed + dt / fadeMs)
      if (speed > target) speed = Math.max(target, speed - dt / fadeMs)
      const eased = speed * speed * (3 - 2 * speed)
      elapsed += dt * eased
      place()
      if (hovering || speed > 0) raf = window.requestAnimationFrame(tick)
      else raf = 0
    }

    const start = () => {
      if (hovering) return
      hovering = true
      wrap.classList.add('is-active')
      place()
      if (reduce) return
      lastNow = performance.now()
      if (!raf) raf = window.requestAnimationFrame(tick)
    }

    const stop = () => {
      hovering = false
      wrap.classList.remove('is-active')
      if (reduce) {
        speed = 0
        window.cancelAnimationFrame(raf)
        raf = 0
      }
    }

    wrap.addEventListener('mouseenter', start)
    wrap.addEventListener('mouseleave', stop)
    const observer = new ResizeObserver(() => {
      place()
    })
    observer.observe(wrap)
    place()
    return () => {
      stop()
      window.cancelAnimationFrame(raf)
      wrap.removeEventListener('mouseenter', start)
      wrap.removeEventListener('mouseleave', stop)
      observer.disconnect()
    }
  }, [])

  return (
    <div className="landing-digest__hero-orbit" ref={wrapRef}>
      {HERO_GRINDER_SRCS.map((src, index) => (
        <img
          key={index}
          data-hero-grinder=""
          src={src}
          alt=""
          aria-hidden="true"
        />
      ))}
      {children}
    </div>
  )
}

const TOKENS = [
  { symbol: 'ETH', src: ethSvg },
  { symbol: 'SOL', src: solSvg },
  { symbol: 'BTC', src: btcSvg },
  { symbol: 'USDC', src: usdcSvg },
] as const

const YIELD_CORE = [
  { symbol: 'USDT', src: usdtSvg },
  { symbol: 'USDC', src: usdcSvg },
  { symbol: 'ETH', src: ethSvg },
  { symbol: 'BTC', src: btcSvg },
] as const

function VaultCowboyFigure({ id }: { id: string }) {
  return (
    <g>
      <defs>
        <linearGradient id={`${id}-hat`} x1="18" y1="4" x2="46" y2="24" gradientUnits="userSpaceOnUse">
          <stop stopColor="#3a3a3a" />
          <stop offset="1" stopColor="#141414" />
        </linearGradient>
        <clipPath id={`${id}-smile`}>
          <path d="M24 30c4 7 12 7 16 0Z" />
        </clipPath>
      </defs>
      <path
        d="M18 40c0-3 4-5 8-5h12c4 0 8 2 8 5v6c0 3-4 5-14 5s-14-2-14-5z"
        fill="#141414"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth="1"
      />
      <circle cx="32" cy="26" r="11" fill="#1c1c1c" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
      <path
        d="M8 24c0-7 10-11 16-5 4 4 12 4 16 0 6-6 16-2 16 5 0 4-8 6-16 4-4-1-12-1-16 0-8 2-16 0-16-4Z"
        fill="#1a1a1a"
        stroke="rgba(255,255,255,0.2)"
        strokeWidth="1"
      />
      <path
        d="M22 22 L23.4 11 C25 6 28.5 4.5 32 8.2 C35.5 4.5 39 6 40.6 11 L42 22 C37.5 19.4 26.5 19.4 22 22Z"
        fill={`url(#${id}-hat)`}
        stroke="rgba(255,255,255,0.2)"
        strokeWidth="1"
      />
      <path d="M21.5 21.2 C27 26 37 26 42.5 21.2 C37 25 27 25 21.5 21.2Z" fill="#ff69b4" />
      <path
        d="M32 27.2 L34.4 31 L29.6 31 Z"
        fill="#2a2a2a"
        stroke="rgba(255,255,255,0.28)"
        strokeWidth="0.7"
        strokeLinejoin="round"
      />
      <path d="M24 30c4 7 12 7 16 0Z" fill="#050505" />
      <g clipPath={`url(#${id}-smile)`}>
        <rect x="24" y="30" width="16" height="2.2" fill="#fff" />
        <rect x="24" y="32.4" width="16" height="5" fill="#fff" />
      </g>
    </g>
  )
}

function VaultCowboy() {
  return (
    <svg className="landing-digest__vault-cowboy" viewBox="0 0 108 74" aria-hidden="true">
      <g transform="translate(9.12 -1) scale(0.84)" opacity="0.88">
        <VaultCowboyFigure id="vault-cowboy-back-left" />
      </g>
      <g transform="translate(45.12 -1) scale(0.84)" opacity="0.88">
        <VaultCowboyFigure id="vault-cowboy-back-right" />
      </g>
      <g transform="translate(22 18)">
        <VaultCowboyFigure id="vault-cowboy-front" />
      </g>
    </svg>
  )
}

const TEASER_QUOTES = ['USDT', 'USDC'] as const
const TEASER_PERIOD_MIN_DAYS = 3
const INDICATIVE_APR_MIN = 0.05
const INDICATIVE_APR_MAX = 0.83
const TEASER_BASES = [
  { symbol: 'ETH', min: 1800, max: 4200 },
  { symbol: 'SOL', min: 80, max: 240 },
  { symbol: 'BTC', min: 42000, max: 98000 },
  { symbol: 'UNI', min: 4, max: 16 },
  { symbol: 'AAVE', min: 80, max: 280 },
  { symbol: 'POL', min: 0.2, max: 0.9 },
  { symbol: 'HYPE', min: 12, max: 48 },
] as const

type TeaserFrame = {
  quote: string
  base: string
  period: string
  spot: string
  startQuote: string
  startBase: string
  quoteAmt: string
  baseAmt: string
  pnlQuote: string
  pnlBase: string
  startMark: string
  inventoryMark: string
  yieldMark: string
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

function formatTeaserPeriod(days: number) {
  if (days < 30) return `${days} days`
  const months = Math.min(13, Math.max(1, Math.round(days / 30)))
  return months === 1 ? '1 month' : `${months} months`
}

function drawTeaserPeriod() {
  if (Math.random() < 0.4) {
    const days = TEASER_PERIOD_MIN_DAYS + Math.floor(Math.random() * (30 - TEASER_PERIOD_MIN_DAYS))
    return formatTeaserPeriod(days)
  }
  const months = 1 + Math.floor(Math.random() * 13)
  return months === 1 ? '1 month' : `${months} months`
}

function nextTeaserPeriod(prev?: string | null) {
  let label = drawTeaserPeriod()
  let guard = 0
  while (prev && label === prev && guard < 10) {
    label = drawTeaserPeriod()
    guard += 1
  }
  return label
}

function teaserPeriodDays(period: string) {
  const dayMatch = /^(\d+) days$/.exec(period)
  if (dayMatch) return Number(dayMatch[1])
  const monthMatch = /^(\d+) months?$/.exec(period)
  if (monthMatch) return Number(monthMatch[1]) * 30
  return TEASER_PERIOD_MIN_DAYS
}

function teaserYieldForPeriod(startMark: number, period: string) {
  const days = Math.max(TEASER_PERIOD_MIN_DAYS, teaserPeriodDays(period))
  const apr = INDICATIVE_APR_MIN + Math.random() * (INDICATIVE_APR_MAX - INDICATIVE_APR_MIN)
  return startMark * apr * (days / 365)
}

function splitTeaserYield(startBase: number, spot: number, yieldUsd: number) {
  if (startBase <= 0 || Math.random() < 0.45) {
    return { pnlQuote: yieldUsd, pnlBase: 0 }
  }
  const baseShare = 0.25 + Math.random() * 0.5
  const pnlBase = (yieldUsd * baseShare) / spot
  return { pnlQuote: yieldUsd - pnlBase * spot, pnlBase }
}

function fmtCompact(n: number, d = 2) {
  const abs = Math.abs(n)
  if (abs < 1e-8) return (0).toFixed(d)
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (abs >= 10_000) return `${Math.round(n / 1_000)}K`
  if (abs >= 100) return n.toFixed(Math.min(d, 2))
  if (abs >= 1) return n.toFixed(d)
  return n.toFixed(Math.max(d, 4))
}

function fmtSigned(n: number, d: number) {
  const v = Math.abs(n) < 1e-8 ? 0 : n
  return `${v >= 0 ? '+' : ''}${fmtCompact(v, d)}`
}

function fmtMark(n: number, signed = false) {
  if (signed) {
    const v = Math.abs(n) < 1e-8 ? 0 : n
    return `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`
  }
  return `$${n.toFixed(2)}`
}

function fmtYieldMark(nums: TeaserNums) {
  if (nums.spot == null) return '—'
  const start = nums.startQuote + nums.startBase * nums.spot
  const yieldUsd = nums.pnlQuote + nums.pnlBase * nums.spot
  const mark = fmtMark(yieldUsd, true)
  if (start <= 0) return mark
  const pct = (yieldUsd / start) * 100
  const signedPct = `${pct >= 0 ? '+' : '-'}${Math.abs(pct).toFixed(2)}%`
  return `${mark} (${signedPct})`
}

type TeaserCharts = {
  price: number[]
  hodl: number[]
  inventory: number[]
  yield: number[]
}

type TeaserNums = {
  quote: string
  base: string
  period: string
  spot: number | null
  startQuote: number
  startBase: number
  quoteAmt: number
  baseAmt: number
  pnlQuote: number
  pnlBase: number
  charts: TeaserCharts | null
}

const PRICE_X = [0, 27.5, 55, 82.5, 110, 137.5, 165, 192.5, 220]
const AREA_X = [0, 27.5, 55, 82.5, 110, 137.5, 165, 192.5, 220]

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

function walkSeries(count: number, start: number, min: number, max: number, step: number, drift = 0) {
  const ys = [clamp(start, min, max)]
  for (let i = 1; i < count; i++) {
    ys.push(clamp(ys[i - 1] + (Math.random() - 0.5) * step + drift, min, max))
  }
  return ys
}

function pricePathToSpots(priceYs: number[], endSpot: number) {
  const lo = Math.min(...priceYs)
  const hi = Math.max(...priceYs)
  return priceYs.map((y, i) => {
    if (i === priceYs.length - 1) return endSpot
    const up = hi === lo ? 0.5 : (hi - y) / (hi - lo)
    return endSpot * (0.88 + up * 0.24)
  })
}

function fitCompareChartY(hodlMarks: number[], strategyMarks: number[], yieldUsd: number) {
  const hodlTop = 42
  const hodlBottom = 66
  const lo = Math.min(...hodlMarks)
  const hi = Math.max(...hodlMarks)
  const span = Math.max(hi - lo, 1)
  const hodl = hodlMarks.map((mark) => {
    if (hi === lo) return (hodlTop + hodlBottom) / 2
    return hodlBottom - ((mark - lo) / span) * (hodlBottom - hodlTop)
  })
  const last = Math.max(1, hodl.length - 1)
  const endGap = 22
  const strategyLo = Math.min(...strategyMarks)
  const strategyHi = Math.max(...strategyMarks)
  const strategySpan = Math.max(strategyHi - strategyLo, 1)
  const inventory = hodl.map((hodlY, i) => {
    if (i === 0 || yieldUsd === 0) return hodlY
    const gap = endGap * Math.min(1, (i / last) * 2.4)
    const wobble = strategyHi === strategyLo
      ? 0
      : ((strategyMarks[i] - strategyLo) / strategySpan - 0.5) * 4
    if (yieldUsd > 0) return clamp(hodlY - gap + wobble, 18, hodlY - Math.min(gap, 10))
    return clamp(hodlY + gap + wobble, hodlY + Math.min(gap, 10), 72)
  })
  inventory[0] = hodl[0]
  return { hodl, inventory }
}

function nextTeaserCharts(sample: {
  startQuote: number
  startBase: number
  spot: number
  quoteAmt: number
  baseAmt: number
}): TeaserCharts {
  const yieldStart = 58 + Math.random() * 10
  const price = walkSeries(PRICE_X.length, 24 + Math.random() * 40, 16, 70, 28)
  const spots = pricePathToSpots(price, sample.spot)
  const hodlMarks = spots.map((spot) => sample.startQuote + sample.startBase * spot)
  const endHodl = sample.startQuote + sample.startBase * sample.spot
  const endStrategy = sample.quoteAmt + sample.baseAmt * sample.spot
  const yieldUsd = endStrategy - endHodl
  const last = Math.max(1, hodlMarks.length - 1)
  const strategyMarks = hodlMarks.map((hodl, i) => {
    if (i === 0) return hodl
    if (i === last) return endStrategy
    const earned = yieldUsd * (i / last)
    const wobble = (Math.random() - 0.5) * Math.abs(yieldUsd) * 0.18
    if (yieldUsd > 0) return hodl + Math.max(Math.abs(yieldUsd) * 0.08, earned + wobble)
    if (yieldUsd < 0) return hodl + Math.min(-Math.abs(yieldUsd) * 0.08, earned + wobble)
    return hodl
  })
  const compared = fitCompareChartY(hodlMarks, strategyMarks, yieldUsd)
  return {
    price,
    hodl: compared.hodl,
    inventory: compared.inventory,
    yield: walkSeries(AREA_X.length, yieldStart, 18, 70, 14, -3.4),
  }
}

function lerpSeries(from: number[], to: number[], t: number) {
  return to.map((y, i) => lerp(from[i] ?? y, y, t))
}

function smoothPath(xs: readonly number[], ys: number[]) {
  let d = `M${xs[0]} ${ys[0].toFixed(1)}`
  for (let i = 1; i < xs.length; i++) {
    const cx = ((xs[i - 1] + xs[i]) / 2).toFixed(1)
    d += `C${cx} ${ys[i - 1].toFixed(1)} ${cx} ${ys[i].toFixed(1)} ${xs[i]} ${ys[i].toFixed(1)}`
  }
  return d
}

function areaPath(xs: readonly number[], ys: number[], bottom = 78) {
  return `${smoothPath(xs, ys)}L${xs[xs.length - 1]} ${bottom}L${xs[0]} ${bottom}Z`
}

const IDLE_PRICE = [28, 30, 46, 66, 52, 30, 16, 34, 64]
const IDLE_HODL = [54, 56, 50, 58, 52, 60, 55, 57, 54]
const IDLE_INVENTORY = [54, 46, 38, 42, 34, 40, 32, 30, 28]

function priceMarkers(ys: number[]) {
  return ys.map((y, i) => ({ x: Math.min(214, Math.max(6, PRICE_X[i])), y }))
}

function idleTeaserNums(): TeaserNums {
  return {
    quote: 'USDT',
    base: 'ETH',
    period: nextTeaserPeriod(),
    spot: null,
    startQuote: 1_000_000,
    startBase: 0,
    quoteAmt: 1_000_000,
    baseAmt: 0,
    pnlQuote: 0,
    pnlBase: 0,
    charts: null,
  }
}

function formatTeaser(nums: TeaserNums): TeaserFrame {
  if (nums.spot == null) {
    return {
      quote: nums.quote,
      base: nums.base,
      period: nums.period,
      spot: '—',
      startQuote: '1.00M',
      startBase: '0.0000',
      quoteAmt: '1.00M',
      baseAmt: '0.0000',
      pnlQuote: '+0.00',
      pnlBase: '+0.0000',
      startMark: '—',
      inventoryMark: '—',
      yieldMark: '—',
    }
  }
  return {
    quote: nums.quote,
    base: nums.base,
    period: nums.period,
    spot: fmtCompact(nums.spot, 2),
    startQuote: fmtCompact(nums.startQuote, 2),
    startBase: fmtCompact(nums.startBase, 4),
    quoteAmt: fmtCompact(nums.quoteAmt, 2),
    baseAmt: fmtCompact(nums.baseAmt, 4),
    pnlQuote: fmtSigned(nums.pnlQuote, 2),
    pnlBase: fmtSigned(nums.pnlBase, 4),
    startMark: fmtMark(nums.startQuote + nums.startBase * nums.spot),
    inventoryMark: fmtMark(nums.quoteAmt + nums.baseAmt * nums.spot),
      yieldMark: fmtYieldMark(nums),
  }
}

let rememberedTeaser: TeaserNums | null = null

function initialTeaserNums(): TeaserNums {
  if (!rememberedTeaser) rememberedTeaser = idleTeaserNums()
  return rememberedTeaser
}

function nextTeaserNums(prev?: TeaserNums | null): TeaserNums {
  let quote = pick(TEASER_QUOTES)
  let base = pick(TEASER_BASES)
  if (prev) {
    let guard = 0
    while (quote === prev.quote && base.symbol === prev.base && guard < 12) {
      quote = pick(TEASER_QUOTES)
      base = pick(TEASER_BASES)
      guard += 1
    }
    if (quote === prev.quote && base.symbol === prev.base) {
      const bases = TEASER_BASES.filter((item) => item.symbol !== prev.base)
      base = pick(bases.length > 0 ? bases : TEASER_BASES)
    }
  }
  const spot = base.min + Math.random() * (base.max - base.min)
  const startQuote = 80_000 + Math.random() * 1_400_000
  const startBase = Math.random() < 0.45 ? 0 : Math.random() * 18
  const period = nextTeaserPeriod(prev?.period)
  const startMark = startQuote + startBase * spot
  const { pnlQuote, pnlBase } = splitTeaserYield(startBase, spot, teaserYieldForPeriod(startMark, period))
  return {
    quote,
    base: base.symbol,
    period,
    spot,
    startQuote,
    startBase,
    quoteAmt: startQuote + pnlQuote,
    baseAmt: startBase + pnlBase,
    pnlQuote,
    pnlBase,
    charts: nextTeaserCharts({
      startQuote,
      startBase,
      spot,
      quoteAmt: startQuote + pnlQuote,
      baseAmt: startBase + pnlBase,
    }),
  }
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function lerpTeaser(from: TeaserNums, to: TeaserNums, t: number): TeaserNums {
  return {
    quote: to.quote,
    base: to.base,
    period: to.period,
    spot: from.spot == null || to.spot == null ? to.spot : lerp(from.spot, to.spot, t),
    startQuote: lerp(from.startQuote, to.startQuote, t),
    startBase: lerp(from.startBase, to.startBase, t),
    quoteAmt: lerp(from.quoteAmt, to.quoteAmt, t),
    baseAmt: lerp(from.baseAmt, to.baseAmt, t),
    pnlQuote: lerp(from.pnlQuote, to.pnlQuote, t),
    pnlBase: lerp(from.pnlBase, to.pnlBase, t),
    charts:
      from.charts && to.charts
        ? {
            price: lerpSeries(from.charts.price, to.charts.price, t),
            hodl: lerpSeries(from.charts.hodl ?? from.charts.price, to.charts.hodl ?? to.charts.price, t),
            inventory: lerpSeries(from.charts.inventory, to.charts.inventory, t),
            yield: lerpSeries(from.charts.yield, to.charts.yield, t),
          }
        : to.charts,
  }
}

function TeaserReadout({
  tone,
  quoteAmt,
  baseAmt,
  quote,
  base,
  mark,
}: {
  tone: 'spot' | 'inventory' | 'yield'
  quoteAmt: string
  baseAmt: string
  quote: string
  base: string
  mark: string
}) {
  return (
    <span className={`landing-digest__teaser-readout landing-digest__teaser-readout--${tone}`}>
      <span>{quoteAmt} <i>{quote}</i></span>
      <span>{baseAmt} <i>{base}</i></span>
      <span className="landing-digest__teaser-readout-mark">{mark}</span>
    </span>
  )
}

const EXITS = [
  {
    title: 'Swap',
    points: [
      <>
        Sell{' '}
        <img className="landing-digest__inline-logo" src={logo} alt="" />
        {' '}<span className="landing-digest__accent">GRAI</span> on the market
      </>,
      'You receive any asset from market',
    ],
    href: APP_EXIT_SWAP,
    cta: 'Open Swap',
    level: 'easy',
  },
  {
    title: 'Vote',
    points: [
      <>
        Vote{' '}
        <img className="landing-digest__inline-logo" src={logo} alt="" />
        {' '}<span className="landing-digest__accent">GRAI</span> for liquidation
      </>,
      <>
        You might receive bribe in{' '}
        <span className="landing-digest__nowrap">
          <img className="landing-digest__inline-logo" src={usdcSvg} alt="" />
          {' '}USDC
        </span>
        {' '}with <span className="landing-digest__accent">2% premium</span>
      </>,
    ],
    href: APP_EXIT_VOTE,
    cta: 'Open Vote',
    level: 'medium',
    note: 'async p2p',
  },
  {
    title: 'Liquidation Ceremony',
    points: [
      <>
        2/3 <span className="landing-digest__accent">GRAI</span> supply for quorum.
      </>,
      'Grinders idle for period.',
      'You redeem pro-rata vault share',
    ],
    href: APP_EXIT_LIQUIDATION,
    cta: 'Open Liquidation',
    level: 'hard',
    note: 'governance',
  },
] as const

const DECK_FLIP_MS = 420

function clearDeckFlipStyles(card: HTMLElement) {
  card.style.position = ''
  card.style.left = ''
  card.style.top = ''
  card.style.width = ''
  card.style.height = ''
  card.style.margin = ''
  card.style.zIndex = ''
  card.style.transform = ''
  card.style.transition = ''
}

function ExitDeck() {
  const [index, setIndex] = useState(0)
  const [spread, setSpread] = useState(false)
  const stackRef = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<{
    height: number
    cards: { left: number; top: number; width: number; height: number }[]
  } | null>(null)
  const flipTimer = useRef(0)
  const dragX = useRef<number | null>(null)
  const swiped = useRef(false)
  const count = EXITS.length

  const go = (dir: number) => {
    setIndex((current) => (current + dir + count) % count)
  }

  const openSpread = () => {
    const stack = stackRef.current
    if (spread || stack?.classList.contains('is-animating')) return
    if (stack) {
      flipFrom.current = {
        height: stack.getBoundingClientRect().height,
        cards: [...stack.querySelectorAll('article')].map((card) => {
          const rect = card.getBoundingClientRect()
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        }),
      }
    }
    setSpread(true)
  }

  useLayoutEffect(() => {
    const from = flipFrom.current
    const stack = stackRef.current
    if (!from || !stack) return

    const cards = [...stack.querySelectorAll<HTMLElement>('article')]
    const restore = () => {
      window.clearTimeout(flipTimer.current)
      cards.forEach((card) => {
        clearDeckFlipStyles(card)
        card.style.transition = 'none'
      })
      stack.style.height = ''
      stack.style.transition = ''
      stack.classList.remove('is-animating')
      stack.getBoundingClientRect()
      cards.forEach((card) => {
        card.style.transition = ''
      })
    }
    const finish = () => {
      restore()
      flipFrom.current = null
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish()
      return
    }

    cards.forEach((card) => {
      card.style.transition = 'none'
    })
    stack.getBoundingClientRect()
    const lastHeight = stack.getBoundingClientRect().height
    const last = cards.map((card) => card.getBoundingClientRect())
    stack.classList.add('is-animating')
    stack.style.transition = 'none'
    stack.style.height = `${from.height}px`

    cards.forEach((card, cardIndex) => {
      const start = from.cards[cardIndex]
      card.style.transition = 'none'
      card.style.position = 'fixed'
      card.style.margin = '0'
      const offset = Number(card.style.getPropertyValue('--deck-offset') || '0')
      card.style.zIndex = spread ? String(20 + cardIndex) : String(30 - offset)
      card.style.transform = 'none'
      card.style.left = `${start.left}px`
      card.style.top = `${start.top}px`
      card.style.width = `${start.width}px`
      card.style.height = `${start.height}px`
    })

    stack.getBoundingClientRect()
    const frame = window.requestAnimationFrame(() => {
      stack.style.transition = `height ${DECK_FLIP_MS}ms ease`
      stack.style.height = `${lastHeight}px`
      cards.forEach((card, cardIndex) => {
        const end = last[cardIndex]
        card.style.transition = `left ${DECK_FLIP_MS}ms ease, top ${DECK_FLIP_MS}ms ease, width ${DECK_FLIP_MS}ms ease, height ${DECK_FLIP_MS}ms ease`
        card.style.left = `${end.left}px`
        card.style.top = `${end.top}px`
        card.style.width = `${end.width}px`
        card.style.height = `${end.height}px`
      })
    })
    flipTimer.current = window.setTimeout(finish, DECK_FLIP_MS + 40)

    return () => {
      window.cancelAnimationFrame(frame)
      restore()
    }
  }, [spread])

  useEffect(() => () => window.clearTimeout(flipTimer.current), [])

  return (
    <div className={`landing-digest__deck${spread ? ' is-spread' : ''}`}>
      <div
        ref={stackRef}
        className={`landing-digest__cards landing-digest__cards--deck${spread ? ' is-spread' : ''}`}
        tabIndex={spread ? undefined : 0}
        role="group"
        aria-roledescription={spread ? 'row' : 'deck'}
        aria-label={spread ? 'Exit options' : 'Exit options deck'}
        onKeyDown={(event) => {
          if (spread) return
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault()
            go(1)
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault()
            go(-1)
          }
        }}
        onPointerDown={(event) => {
          if (spread) return
          if ((event.target as HTMLElement).closest('a')) return
          swiped.current = false
          dragX.current = event.clientX
        }}
        onPointerUp={(event) => {
          if (spread) return
          if (dragX.current == null) return
          const delta = event.clientX - dragX.current
          dragX.current = null
          if (Math.abs(delta) < 36) return
          swiped.current = true
          go(delta < 0 ? 1 : -1)
        }}
        onPointerCancel={() => {
          dragX.current = null
        }}
      >
        {EXITS.map((exit, cardIndex) => {
          const offset = (cardIndex - index + count) % count
          const front = spread || offset === 0
          return (
            <article
              key={exit.title}
              className={front ? 'is-front' : undefined}
              style={{ ['--deck-offset' as string]: spread ? '0' : String(offset) }}
              aria-hidden={!front}
              onClick={() => {
                if (spread) return
                if (swiped.current) {
                  swiped.current = false
                  return
                }
                if (!front) setIndex(cardIndex)
              }}
            >
              <span className="landing-digest__card-num" aria-hidden="true">{cardIndex + 1}</span>
              <h3>{exit.title}</h3>
              <span className={`landing-digest__card-level landing-digest__card-level--${exit.level}`}>{exit.level}</span>
              <ul className="landing-digest__card-points">
                {exit.points.map((point, pointIndex) => (
                  <li key={pointIndex}>{point}</li>
                ))}
              </ul>
              <span className="landing-digest__card-action">
                <Link to={exit.href} tabIndex={front ? 0 : -1}>
                  {exit.cta}
                  <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
                </Link>
                {'note' in exit ? (
                  <span className={`landing-digest__card-note landing-digest__card-note--${exit.level}`}>{exit.note}</span>
                ) : null}
              </span>
            </article>
          )
        })}
      </div>
      {spread ? null : (
        <div className="landing-digest__deck-nav">
          <div className="landing-digest__deck-pager">
            <button type="button" onClick={() => go(-1)} aria-label="Previous exit card">
              ‹
            </button>
            <span>{index + 1} / {count}</span>
            <button type="button" onClick={() => go(1)} aria-label="Next exit card">
              ›
            </button>
          </div>
          <button
            type="button"
            className="landing-digest__deck-spread"
            onClick={openSpread}
            aria-label="Spread"
          >
            Spread
          </button>
        </div>
      )}
    </div>
  )
}

export function LandingDigest() {
  const founder = TEAM[0]
  const [teaser, setTeaser] = useState(() => formatTeaser(initialTeaserNums()))
  const [charts, setCharts] = useState<TeaserCharts | null>(() => rememberedTeaser?.charts ?? null)
  const [teaserFading, setTeaserFading] = useState(false)
  const [leverPulled, setLeverPulled] = useState(false)
  const [leverDragging, setLeverDragging] = useState(false)
  const [leverAngle, setLeverAngle] = useState(0)
  const [product, setProduct] = useState<'grai' | 'grinder'>('grai')
  const teaserNums = useRef<TeaserNums | null>(rememberedTeaser ?? initialTeaserNums())
  const teaserBusy = useRef(false)
  const teaserRaf = useRef(0)
  const teaserFadeTimer = useRef(0)
  const leverTimer = useRef(0)
  const leverDrag = useRef<{ startY: number; angle: number } | null>(null)

  useEffect(() => () => {
    window.clearTimeout(teaserFadeTimer.current)
    window.clearTimeout(leverTimer.current)
    window.cancelAnimationFrame(teaserRaf.current)
  }, [])

  const pullTeaser = () => {
    if (teaserBusy.current) return
    teaserBusy.current = true
    setLeverPulled(true)
    setLeverAngle(46)
    leverTimer.current = window.setTimeout(() => {
      setLeverPulled(false)
      setLeverAngle(0)
    }, 520)

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const show = (nums: TeaserNums) => {
      rememberedTeaser = nums
      teaserNums.current = nums
      setTeaser(formatTeaser(nums))
      setCharts(nums.charts)
    }
    const finish = () => {
      teaserBusy.current = false
    }
    const target = nextTeaserNums(teaserNums.current)
    const from = teaserNums.current
    const pairChanged = !from || from.quote !== target.quote || from.base !== target.base || from.spot == null
    if (reduceMotion || pairChanged) {
      if (reduceMotion) {
        show(target)
        finish()
        return
      }
      setTeaserFading(true)
      teaserFadeTimer.current = window.setTimeout(() => {
        show(target)
        setTeaserFading(false)
        finish()
      }, 320)
      return
    }
    const started = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / 900)
      const eased = t * t * (3 - 2 * t)
      show(lerpTeaser(from, target, eased))
      if (t < 1) teaserRaf.current = window.requestAnimationFrame(step)
      else {
        show(target)
        finish()
      }
    }
    teaserRaf.current = window.requestAnimationFrame(step)
  }

  const renderCheckSlot = () => (
        <div className="landing-digest__check-slot">
        <div
          className={`landing-digest__teaser${teaserFading ? ' is-fading' : ''}`}
          role="img"
          aria-label={`Example backtest slot for ${teaser.period}, showing HODL, inventory, and yield.`}
        >
          <span className="landing-digest__teaser-chrome" aria-hidden="true" />
          <span className="landing-digest__teaser-reels">
            <span className="landing-digest__teaser-step landing-digest__teaser-step--chart">
              <span className="landing-digest__teaser-window">
                <span className="landing-digest__teaser-spot">
                  <span className="landing-digest__teaser-spot-label">PRICE:</span>
                  <b>{teaser.spot}</b>
                  <em>{teaser.quote}/{teaser.base}</em>
                </span>
                <svg className="landing-digest__teaser-chart" viewBox="0 0 220 88" preserveAspectRatio="none">
                  <path d={smoothPath(PRICE_X, charts?.price ?? IDLE_PRICE)} />
                  {priceMarkers(charts?.price ?? IDLE_PRICE).map((point) => (
                    <circle key={`${point.x}-${point.y.toFixed(1)}`} cx={point.x} cy={point.y} r="3.6" />
                  ))}
                </svg>
              </span>
              <small>HODL</small>
              <TeaserReadout
                tone="spot"
                quoteAmt={teaser.startQuote}
                baseAmt={teaser.startBase}
                quote={teaser.quote}
                base={teaser.base}
                mark={teaser.startMark}
              />
            </span>
            <span className="landing-digest__teaser-step landing-digest__teaser-step--inventory">
              <span className="landing-digest__teaser-window">
                <span className="landing-digest__teaser-inventory-label">Inventory</span>
                <svg className="landing-digest__teaser-chart landing-digest__teaser-chart--inventory" viewBox="0 0 220 88" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="landing-digest-inventory-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.32" />
                      <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <path
                    className="landing-digest__teaser-chart-area"
                    d={charts ? areaPath(AREA_X, charts.inventory) : areaPath(AREA_X, IDLE_INVENTORY)}
                  />
                  <path
                    className="landing-digest__teaser-chart-hodl"
                    d={smoothPath(AREA_X, charts?.hodl ?? IDLE_HODL)}
                  />
                  <path d={charts ? smoothPath(AREA_X, charts.inventory) : smoothPath(AREA_X, IDLE_INVENTORY)} />
                </svg>
                <span className="landing-digest__teaser-compare" aria-hidden="true">
                  <i className="is-hodl">HODL</i>
                  <i className="is-strategy">Strategy</i>
                </span>
              </span>
              <small>Strategy</small>
              <TeaserReadout
                tone="inventory"
                quoteAmt={teaser.quoteAmt}
                baseAmt={teaser.baseAmt}
                quote={teaser.quote}
                base={teaser.base}
                mark={teaser.inventoryMark}
              />
            </span>
            <span className="landing-digest__teaser-step landing-digest__teaser-step--yield">
              <span className="landing-digest__teaser-window">
                <span className="landing-digest__teaser-period">
                  <span className="landing-digest__teaser-period-label">PERIOD:</span>
                  {teaser.period}
                </span>
                <svg className="landing-digest__teaser-chart landing-digest__teaser-chart--yield" viewBox="0 0 220 88" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="landing-digest-yield-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#4ade80" stopOpacity="0.34" />
                      <stop offset="100%" stopColor="#4ade80" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <path
                    className="landing-digest__teaser-chart-area"
                    d={charts ? areaPath(AREA_X, charts.yield) : 'M0 60C30 58 48 34 80 38S125 22 155 30S195 50 220 32V78H0Z'}
                  />
                  <path d={charts ? smoothPath(AREA_X, charts.yield) : 'M0 60C30 58 48 34 80 38S125 22 155 30S195 50 220 32'} />
                </svg>
              </span>
              <small>Yield</small>
              <TeaserReadout
                tone="yield"
                quoteAmt={teaser.pnlQuote}
                baseAmt={teaser.pnlBase}
                quote={teaser.quote}
                base={teaser.base}
                mark={teaser.yieldMark}
              />
            </span>
          </span>
        </div>
        <button
          type="button"
          className={`landing-digest__teaser-lever${leverPulled ? ' is-pulled' : ''}${leverDragging ? ' is-dragging' : ''}`}
          aria-label="Sample the slot"
          style={{ ['--lever-angle' as string]: `${leverAngle}deg` }}
          onPointerDown={(event) => {
            if (teaserBusy.current) return
            if (event.cancelable) event.preventDefault()
            leverDrag.current = { startY: event.clientY, angle: 0 }
            setLeverDragging(true)
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const drag = leverDrag.current
            if (!drag) return
            const angle = Math.max(0, Math.min(46, (event.clientY - drag.startY) * 0.62))
            drag.angle = angle
            setLeverAngle(angle)
          }}
          onPointerUp={() => {
            const drag = leverDrag.current
            leverDrag.current = null
            setLeverDragging(false)
            if (!drag) return
            if (drag.angle >= 20 || drag.angle < 4) pullTeaser()
            else setLeverAngle(0)
          }}
          onPointerCancel={() => {
            leverDrag.current = null
            setLeverDragging(false)
            if (!teaserBusy.current) setLeverAngle(0)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              pullTeaser()
            }
          }}
        >
          <span className="landing-digest__teaser-lever-arm" aria-hidden="true">
            <span className="landing-digest__teaser-lever-grip">
              <span className="landing-digest__teaser-lever-grip-top" />
            </span>
            <span className="landing-digest__teaser-lever-collar" />
            <span className="landing-digest__teaser-lever-shaft" />
          </span>
          <span className="landing-digest__teaser-lever-hub" aria-hidden="true">
            <span className="landing-digest__teaser-lever-ball" />
          </span>
          <span className="landing-digest__teaser-lever-label" aria-hidden="true">sample</span>
        </button>
        </div>
  )

  return (
    <div className="landing-digest">
      <section className="landing-digest__hero">
        <HeroGrinderOrbit>
          <h1 className="landing-digest__hero-pixel">
            <span className="landing-digest__hero-title">GrindURUS</span>
            <img src={grindurusPixel} alt="" aria-hidden="true" />
          </h1>
        </HeroGrinderOrbit>
        <p className="landing-digest__tagline">Strategy for Turning Assets Volatility into Yield</p>

        <LandingDigestStats />

        <div className="landing-digest__hero-actions">
          <Button href={APP_HOME} size="md" viewTransition>
            Open App
          </Button>
        </div>

        <div className="landing-digest__integrated">
          <h2>Integrated With</h2>
          <ul className="landing-digest__partners">
            {INTEGRATED_PARTNERS.map((partner) => (
              <li key={partner.id}>
                <a href={partner.href} target="_blank" rel="noopener noreferrer">
                  <img src={partner.img} alt="" />
                  <span>{partner.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="landing-digest__products" role="tablist" aria-label="Products">
        <button
          type="button"
          role="tab"
          id="landing-product-grinder"
          aria-selected={product === 'grinder'}
          aria-controls="landing-product-panel"
          className={`landing-digest__product${product === 'grinder' ? ' is-selected' : ''}`}
          onClick={() => setProduct('grinder')}
        >
          <span className="landing-digest__product-level">PRODUCT 01</span>
          <h3>
            <img className="landing-digest__product-icon landing-digest__product-icon--grinder" src={PRODUCT_GRINDER_SRC} alt="" aria-hidden="true" />
            Grinder
          </h3>
          <span className="landing-digest__product-sub">Strategy Application</span>
          <span className="landing-digest__product-note">B2B Outcome as a Service</span>
        </button>
        <button
          type="button"
          role="tab"
          id="landing-product-grai"
          aria-selected={product === 'grai'}
          aria-controls="landing-product-panel"
          className={`landing-digest__product${product === 'grai' ? ' is-selected' : ''}`}
          onClick={() => setProduct('grai')}
        >
          <span className="landing-digest__product-level">PRODUCT 02</span>
          <h3>
            <img className="landing-digest__product-icon" src={logo} alt="" aria-hidden="true" />
            GRAI
          </h3>
          <span className="landing-digest__product-sub">Onchain Vault</span>
          <span className="landing-digest__product-note">B2C2C Yield Economy</span>
        </button>
      </div>

      <div
        id="landing-product-panel"
        role="tabpanel"
        aria-labelledby={product === 'grai' ? 'landing-product-grai' : 'landing-product-grinder'}
      >
      {product === 'grai' ? (
      <>
      <div className="landing-digest__protocol">
        <div className="landing-digest__flow">
        <h2>Onchain Vault</h2>
        <figure className="landing-digest__vault" aria-label="Vault cycle">
          <div className="landing-digest__cycle">
            <div className="landing-digest__cycle-node landing-digest__cycle-node--user" aria-label="Investors">
              <VaultCowboy />
              <span className="landing-digest__vault-label">INVESTORS</span>
              <span className="landing-digest__vault-visual landing-digest__vault-visual--tokens">
                {TOKENS.map((token) => (
                  <img key={token.symbol} src={token.src} alt={token.symbol} />
                ))}
              </span>
            </div>

            <div className="landing-digest__cycle-flow">
              <svg className="landing-digest__cycle-svg" viewBox="0 0 120 168" aria-hidden="true">
                <defs>
                  <marker id="landing-vault-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1.2 L 8.2 5 L 0 8.8 Z" fill="#ff69b4" />
                  </marker>
                </defs>
                <path className="landing-digest__cycle-path" d="M 6 52 H 108" markerEnd="url(#landing-vault-arrow)" />
                <path className="landing-digest__cycle-path" d="M 114 116 H 12" markerEnd="url(#landing-vault-arrow)" />
              </svg>
              <span className="landing-digest__cycle-edge landing-digest__cycle-edge--in">
                <span className="landing-digest__vault-visual landing-digest__vault-visual--tokens" aria-hidden="true">
                  {TOKENS.slice(0, 2).map((token) => (
                    <img key={token.symbol} src={token.src} alt="" />
                  ))}
                </span>
                <span>Assets</span>
              </span>
              <span className="landing-digest__cycle-edge landing-digest__cycle-edge--out">
                <span className="landing-digest__vault-visual landing-digest__vault-visual--yield" aria-hidden="true">
                  {YIELD_CORE.slice(0, 2).map((token) => (
                    <img key={token.symbol} src={token.src} alt="" />
                  ))}
                </span>
                <span>Yield</span>
              </span>
            </div>

            <div className="landing-digest__cycle-node landing-digest__cycle-node--grai">
              <span className="landing-digest__vault-seal-stage">
                <span className="landing-digest__vault-asset-orbit" aria-hidden="true">
                  <span className="landing-digest__orbit">
                    {TOKENS.map((token, index) => (
                      <span
                        key={token.symbol}
                        className="landing-digest__orbit-arm"
                        style={{ '--orbit-i': index } as CSSProperties}
                      >
                        <img src={token.src} alt="" />
                      </span>
                    ))}
                  </span>
                </span>
                <span className="landing-digest__vault-seal">
                  <img src={logo} alt="" />
                </span>
              </span>
              <span className="landing-digest__vault-copy">
                <span className="landing-digest__vault-label">GRAI</span>
                <span className="landing-digest__vault-caption">Onchain Vault</span>
              </span>
              <div className="landing-digest__vault-mill">
                <span className="landing-digest__vault-bots">
                  {VAULT_GRINDERS.map((src) => (
                    <img key={src} src={src} alt="" />
                  ))}
                </span>
                <span className="landing-digest__vault-copy">
                  <span className="landing-digest__vault-label">GRINDERS</span>
                </span>
              </div>
            </div>
          </div>
          <figcaption className="landing-digest__cycle-caption">
            You deposit assets into GRAI and receive a vault share. Grinders inside the vault execute the strategy. GRAI returns yield to you.
          </figcaption>
        </figure>
        </div>

      <section className="landing-digest__section landing-digest__section--plain">
        <h2>Exit Options</h2>
        <ExitDeck />
      </section>
      </div>

      <section className="landing-digest__section landing-digest__section--plain">
        <h2>Participation</h2>
        <div className="landing-digest__cards landing-digest__cards--participation">
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Invest</h3>
            <ol className="landing-digest__card-points landing-digest__card-points--numbered">
              <li>
                Deposit assets into{' '}
                <img className="landing-digest__inline-logo" src={logo} alt="" />
                {' '}<span className="landing-digest__accent">GRAI</span>
              </li>
              <li>
                Earn <span className="landing-digest__accent">5%-83% volatile APR</span>
              </li>
            </ol>
            <Link to={APP_HOME}>
              Enter Pool
              <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
            </Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Claim</h3>
            <ol className="landing-digest__card-points landing-digest__card-points--numbered">
              <li>Claim yield to investor</li>
              <li>
                Earn <span className="landing-digest__accent">1% of the investor&apos;s yield</span>
              </li>
            </ol>
            <Link to={APP_CLAIM}>
              Explore Claim Map
              <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
            </Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Bribe</h3>
            <ol className="landing-digest__card-points landing-digest__card-points--numbered">
              <li>
                Buy{' '}
                <img className="landing-digest__inline-logo" src={logo} alt="" />
                {' '}<span className="landing-digest__accent">GRAI</span> directly from voters
              </li>
              <li>
                Receive{' '}
                <img className="landing-digest__inline-logo" src={logo} alt="" />
                {' '}<span className="landing-digest__accent">GRAI</span> up to <span className="landing-digest__accent">2% discount</span>
              </li>
            </ol>
            <Link to={APP_EXIT_VOTE}>
              Explore Bribe Map
              <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
            </Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Affiliate</h3>
            <ol className="landing-digest__card-points landing-digest__card-points--numbered">
              <li>
                Invite investors into{' '}
                <img className="landing-digest__inline-logo" src={logo} alt="" />
                {' '}<span className="landing-digest__accent">GRAI</span> via your link
              </li>
              <li>
                Earn up to <span className="landing-digest__accent">5% revenue share</span> and appreciating affiliate position
              </li>
            </ol>
            <Link to={APP_AFFILIATE}>
              Become Affiliate
              <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
            </Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Poach</h3>
            <ol className="landing-digest__card-points landing-digest__card-points--numbered">
              <li>
                Buy someone&apos;s appreciating affiliate position with{' '}
                <img className="landing-digest__inline-logo" src={logo} alt="" />
                {' '}<span className="landing-digest__accent">GRAI</span>
              </li>
              <li>
                Possess someone&apos;s affiliate position <span className="landing-digest__accent">revenue share</span>
              </li>
            </ol>
            <Link to={APP_AFFILIATE}>
              Explore Affiliate Map
              <span className="landing-digest__card-arrow" aria-hidden="true">→</span>
            </Link>
          </article>
          <article className="landing-digest__card-slot">
            <span className="landing-digest__card-num" aria-hidden="true">•</span>
            <h3>Arbitrage</h3>
          </article>
        </div>
        <div className="landing-digest__hero-actions landing-digest__hero-actions--close">
          <Button href={APP_HOME} size="md" viewTransition>
            Open App
          </Button>
        </div>
      </section>
      </>
      ) : (
      <>
      <section className="landing-digest__section landing-digest__check">
        <h2>Strategy Application</h2>
        {renderCheckSlot()}
        <p className="landing-digest__check-risk">
          Yield depends on market volatility{' '}
          <span className="landing-digest__sigma" aria-label="sigma">σ</span>
          {' '}and Grinders' risk mitigation framework.
        </p>
        <Button href={APP_BACKTEST} size="md" className="landing-digest__check-cta">
          Launch Backtest
        </Button>
      </section>

      <section className="landing-digest__close">
        <article className="landing-digest__offer">
          <h3>B2B OaaS</h3>
          <p>Run your own Grinder for your fund, DAO, treasury or family office.</p>
          <Link to={APP_B2B}>Request Access →</Link>
        </article>
      </section>
      </>
      )}
      </div>

      <section className="landing-digest__close">
        {founder ? (
          <div className="landing-digest__team">
            <img src={founder.photo} alt={founder.fullname} />
            <span>
              {founder.fullname}
              <small>{founder.role}</small>
            </span>
            <span className="landing-digest__team-links">
              <a
                href={founder.linkedin}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${founder.fullname} on LinkedIn`}
                title="LinkedIn"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zM7.12 20.45H3.56V9h3.56v11.45zM22.23 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z" />
                </svg>
              </a>
              {founder.email ? (
                <a href={`mailto:${founder.email}`} aria-label={`Email ${founder.fullname}`} title={founder.email}>
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <path d="M1.5 8.67v8.58A2.25 2.25 0 0 0 3.75 19.5h16.5a2.25 2.25 0 0 0 2.25-2.25V8.67l-8.78 5.59a2.25 2.25 0 0 1-2.44 0L1.5 8.67z" />
                    <path d="M22.5 6.91V6.75a2.25 2.25 0 0 0-2.25-2.25H3.75A2.25 2.25 0 0 0 1.5 6.75v.16l9.29 5.92a.75.75 0 0 0 .81 0L22.5 6.91z" />
                  </svg>
                </a>
              ) : null}
            </span>
          </div>
        ) : null}
      </section>
    </div>
  )
}
