import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { toast } from 'react-toastify'
import { x402Client, wrapFetchWithPayment } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { ExactSvmScheme } from '@x402/svm/exact/client'
import { getBase64EncodedWireTransaction, getTransactionDecoder } from '@solana/kit'
import { VersionedTransaction, PublicKey, type Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { createPublicClient, erc20Abi, formatUnits, type Chain } from 'viem'
import { mainnet, base, arbitrum, polygon } from 'viem/chains'
import { GraiUiCaret } from '../components/grai/GraiUiCaret'
import { SolanaClusterIcon } from '../components/SolanaClusterIcon'
import { EvmChainListIcon } from '../components/WalletNetworkSelect'
import { getAssociatedTokenAddress } from '../grai/pdas'
import { SOLANA_USDC_MAINNET } from '../grs/solana/quoteAssets'
import { consumeCompleteSseEvents } from '../utils/sseParser'
import { useActiveWallet } from '../wallets/useActiveWallet'
import { useEvmWallet } from '../wallets/useEvmWallet'
import { useEvmWalletClient } from '../wallets/EvmWalletClientContext'
import { useSolanaWallet } from '../wallets/useSolanaWallet'
import { useWalletContext, type EvmChain } from '../wallets/AppWalletProvider'
import { evmHttpTransport } from '../wallets/evmTransports'
import { SOLANA_MAINNET_GENESIS } from '../wallets/caip2Network'
import './BackslotPage.css'

type BackslotMode = 'arcade' | 'pro'

const BACKTEST_API_URL_PROD = 'https://backtest.grindurus.xyz'
const BACKTEST_API_URL_DEV = 'http://localhost:8001'

/** Same payment methods as Backtest; free stays DEV-only for arcade smoke tests. */
const PAY_METHODS = import.meta.env.DEV
  ? (['x402', 'promocode', 'free'] as const)
  : (['x402', 'promocode'] as const)
type PayMethod = (typeof PAY_METHODS)[number]
const PAY_METHOD_LABEL: Record<PayMethod, string> = {
  x402: 'x402',
  promocode: 'promocode',
  ...(import.meta.env.DEV ? { free: 'free (dev)' } : {}),
} as Record<PayMethod, string>
const USDC_ICON_URL = 'https://assets.coingecko.com/coins/images/6319/small/usdc.png'
const X402_SOLANA_MAINNET = `solana:${SOLANA_MAINNET_GENESIS}` as const
const X402_EVM_CHAIN_IDS = [1, 8453, 42161, 137] as const
type X402EvmChainId = (typeof X402_EVM_CHAIN_IDS)[number]
const X402_BASE_CHAIN_ID = 8453
const X402_EVM_SWITCH_OPTIONS: ReadonlyArray<{
  chainId: X402EvmChainId
  name: string
  evmChain: EvmChain
}> = [
  { chainId: 1, name: 'Ethereum', evmChain: 'ethereum' },
  { chainId: 8453, name: 'Base', evmChain: 'base' },
  { chainId: 42161, name: 'Arbitrum', evmChain: 'arbitrum' },
  { chainId: 137, name: 'Polygon', evmChain: 'polygon' },
]
const X402_USDC_BY_CHAIN: Record<number, `0x${string}`> = {
  1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  42161: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  137: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
}
const X402_VIEM_CHAIN: Record<number, Chain> = {
  1: mainnet,
  8453: base,
  42161: arbitrum,
  137: polygon,
}
const MIN_PLAY_BID_USDC = 1

function isX402EvmChainId(chainId: number | undefined | null): chainId is X402EvmChainId {
  return typeof chainId === 'number' && (X402_EVM_CHAIN_IDS as readonly number[]).includes(chainId)
}

function formatUsdcDisplay(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '0'
  if (amount >= 1) return amount.toFixed(2)
  return amount.toFixed(4).replace(/\.?0+$/, '') || '0'
}

async function fetchEvmUsdcBalance(chainId: number, owner: `0x${string}`): Promise<number> {
  const token = X402_USDC_BY_CHAIN[chainId]
  const chain = X402_VIEM_CHAIN[chainId]
  if (!token || !chain) return 0
  const client = createPublicClient({
    chain,
    transport: evmHttpTransport(chainId),
  })
  const raw = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [owner],
  })
  return Number(formatUnits(raw, 6))
}

async function fetchSolanaUsdcBalance(connection: Connection, ownerBase58: string): Promise<number> {
  try {
    const owner = new PublicKey(ownerBase58)
    const ata = getAssociatedTokenAddress(new PublicKey(SOLANA_USDC_MAINNET), owner)
    const info = await connection.getTokenAccountBalance(ata).catch(() => null)
    if (!info) return 0
    if (info.value.uiAmountString != null && info.value.uiAmountString !== '') {
      return Number(info.value.uiAmountString) || 0
    }
    return info.value.uiAmount ?? 0
  } catch {
    return 0
  }
}

async function fetchX402UsdcBalance(params: {
  walletNetwork: string | null
  chainId: number | undefined
  evmAddress: string | undefined
  solanaAddress: string | undefined
  solanaConnection: Connection | null | undefined
}): Promise<number> {
  const network = params.walletNetwork ?? ''
  const evmMatch = /^eip155:(\d+)$/.exec(network)
  if (evmMatch) {
    const payChainId = Number(evmMatch[1])
    if (!params.evmAddress || !X402_USDC_BY_CHAIN[payChainId]) return 0
    return fetchEvmUsdcBalance(payChainId, params.evmAddress as `0x${string}`)
  }
  if (network.startsWith('solana:')) {
    if (!params.solanaAddress || !params.solanaConnection) return 0
    return fetchSolanaUsdcBalance(params.solanaConnection, params.solanaAddress)
  }
  if (params.chainId && X402_USDC_BY_CHAIN[params.chainId] && params.evmAddress) {
    return fetchEvmUsdcBalance(params.chainId, params.evmAddress as `0x${string}`)
  }
  if (params.solanaAddress && params.solanaConnection) {
    return fetchSolanaUsdcBalance(params.solanaConnection, params.solanaAddress)
  }
  return 0
}

function BackslotUsdcTickerIcon({ size = 14 }: { size?: number }) {
  return (
    <img
      className="backtest-usdc-ticker-icon"
      src={USDC_ICON_URL}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
    />
  )
}

function solanaWalletWalletSignerReady(
  signTransaction: unknown
): signTransaction is (tx: unknown) => Promise<{ serialize: () => Uint8Array }> {
  return typeof signTransaction === 'function'
}

const PAY_METHOD_CAPTION_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="20" height="14" x="2" y="5" rx="2" />
    <line x1="2" x2="22" y1="10" y2="10" />
  </svg>
)
const PAY_METHOD_ICON: Record<PayMethod, ReactNode> = {
  x402: (
    <img
      src={USDC_ICON_URL}
      alt=""
      width={16}
      height={16}
      className="backtest-pay-method-brand-icon"
      decoding="async"
    />
  ),
  promocode: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
      <path d="M9 12h6" />
    </svg>
  ),
  ...(import.meta.env.DEV
    ? {
        free: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2v20" />
            <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
          </svg>
        ),
      }
    : {}),
} as Record<PayMethod, ReactNode>

type ReelKind = 'inventory' | 'yield' | 'spot'

const DEFAULT_BASE_ASSETS = ['ETH', 'WETH'] as const
const DEFAULT_QUOTE_ASSETS = ['USDC', 'USDT'] as const

type ApiSymbols = {
  base_assets?: unknown
  quote_assets?: unknown
  icons?: unknown
}

type ReelFrame = { stroke: string; series: number[] }
type ReelBundle = { frames: ReelFrame[] }
type BackslotReels = Partial<Record<ReelKind, ReelBundle>>

const REEL_POINTS = 28
const REEL_STROKES: Record<ReelKind, string[]> = {
  inventory: ['#7dd3fc', '#38bdf8', '#bae6fd', '#0ea5e9', '#7dd3fc'],
  yield: ['#22c55e', '#ef4444', '#4ade80', '#f97316', '#22c55e'],
  spot: ['#ff69b4', '#ff8ac8', '#ff1493', '#fb7185', '#ff69b4'],
}

function framesFromPrimary(kind: ReelKind, primary: number[], seed: number): ReelFrame[] {
  const strokes = REEL_STROKES[kind]
  return strokes.map((stroke, i) => {
    if (i === 0 && primary.length >= 2) {
      const seriesVals = primary.slice(-REEL_POINTS)
      return { stroke, series: seriesVals }
    }
    return {
      stroke,
      series: series(seed * 31 + i * 97 + kind.length * 13, REEL_POINTS, 0.2, 3.2),
    }
  })
}

function numField(o: Record<string, unknown>, key: string): number | null {
  const n = Number(o[key])
  return Number.isFinite(n) ? n : null
}

const FALLBACK_ASSET_ICON_URLS: Record<string, string> = {
  ETH: 'https://assets.coingecko.com/coins/images/279/small/ethereum.png',
  WETH: 'https://assets.coingecko.com/coins/images/2518/small/weth.png',
  BTC: 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png',
  SOL: 'https://assets.coingecko.com/coins/images/4128/small/solana.png',
  USDC: USDC_ICON_URL,
  USDT: 'https://assets.coingecko.com/coins/images/325/small/Tether.png',
}

function normalizeAssetSym(value: string) {
  return value.trim().toUpperCase()
}

function assetIconUrl(symbol: string, icons?: Record<string, string>): string | null {
  const key = normalizeAssetSym(symbol)
  if (!key) return null
  return icons?.[key] ?? FALLBACK_ASSET_ICON_URLS[key] ?? null
}

function AssetIcon({
  symbol,
  size = 20,
  icons,
}: {
  symbol: string
  size?: number
  icons?: Record<string, string>
}) {
  const src = assetIconUrl(symbol, icons)
  if (!src) {
    return <span className="backslot-asset-icon backslot-asset-icon--empty" aria-hidden="true" />
  }
  return (
    <img
      className="backslot-asset-icon"
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
    />
  )
}

function normalizeSymbolList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => normalizeAssetSym(item)),
    ),
  )
}

type BackslotSession = {
  session_id: string
  queue_id: string
  status: string
  spin_seed: number
  initial_quote_stake: string
  next_top_up: string
  paid_total: string
  top_up_count: number
  can_top_up: boolean
  reels: BackslotReels
  quote_asset: string
  period_start?: string
  period_end?: string
  base_balance_start?: string
  quote_balance_start?: string
  live?: {
    balance_base?: number | null
    balance_quote?: number | null
    pnl_quote?: number | null
    spot_price?: number | null
  } | null
}

function stripTrailingSlash(url: string) {
  return url.replace(/\/+$/, '')
}

function clampNum(n: number, min: number, max: number) {
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

function randomAmount(symbol: string, decimals: number): number {
  const sym = normalizeAssetSym(symbol)
  const isStable = sym === 'USDC' || sym === 'USDT' || sym === 'USD' || sym === 'DAI'
  const isEth = sym === 'ETH' || sym === 'WETH'
  const isBtc = sym === 'BTC' || sym === 'WBTC'
  let value: number
  if (isStable) value = 50 + Math.random() * 9950
  else if (isEth) value = 0.1 + Math.random() * 19.9
  else if (isBtc) value = 0.01 + Math.random() * 1.99
  else value = 1 + Math.random() * 99
  return Number(value.toFixed(decimals))
}

function fmt(n: number, d = 2) {
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

function fmtCompact(n: number, d = 2) {
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs < 1e-8) return (0).toFixed(d)
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (abs >= 10_000) return `${(n / 1_000).toFixed(2)}K`
  if (abs >= 100) return n.toFixed(Math.min(d, 2))
  if (abs >= 1) return n.toFixed(d)
  if (abs >= 0.0001) return n.toFixed(Math.max(d, 4))
  return n.toFixed(8).replace(/\.?0+$/, '') || '0'
}

function niceNum(range: number, round: boolean): number {
  const safe = Math.max(Math.abs(range), Number.MIN_VALUE)
  const exp = Math.floor(Math.log10(safe))
  const frac = safe / 10 ** exp
  let nice: number
  if (round) {
    if (frac < 1.5) nice = 1
    else if (frac < 3) nice = 2
    else if (frac < 7) nice = 5
    else nice = 10
  } else if (frac <= 1) nice = 1
  else if (frac <= 2) nice = 2
  else if (frac <= 5) nice = 5
  else nice = 10
  return nice * 10 ** exp
}

/** Padded nice range + distinct tick values for dual Y axes. */
function niceAxis(
  rawMin: number,
  rawMax: number,
  tickCount = 4,
): { min: number; max: number; ticks: number[] } {
  let lo = Number.isFinite(rawMin) ? rawMin : 0
  let hi = Number.isFinite(rawMax) ? rawMax : 1
  if (hi < lo) {
    const swap = lo
    lo = hi
    hi = swap
  }
  const span0 = hi - lo
  if (span0 < Math.max(Math.abs(hi) * 1e-9, 1e-12)) {
    const pad = Math.max(Math.abs(lo) * 0.1, 1e-6)
    lo -= pad
    hi += pad
  } else {
    const pad = span0 * 0.1
    lo -= pad
    hi += pad
  }
  const range = niceNum(hi - lo, false)
  const step = Math.max(niceNum(range / Math.max(1, tickCount - 1), true), Number.MIN_VALUE)
  const niceMin = Math.floor(lo / step) * step
  const niceMax = Math.ceil(hi / step) * step
  const ticks: number[] = []
  const steps = Math.max(1, Math.round((niceMax - niceMin) / step))
  for (let i = 0; i <= steps; i++) {
    ticks.push(niceMin + i * step)
  }
  // Keep ~3–5 labels; drop middles if too dense.
  if (ticks.length > 5) {
    const kept = [ticks[0], ticks[Math.floor(ticks.length / 3)], ticks[Math.floor((2 * ticks.length) / 3)], ticks[ticks.length - 1]]
    return { min: niceMin, max: niceMax, ticks: kept }
  }
  return { min: niceMin, max: niceMax, ticks }
}

function fmtAxisTick(n: number, ticks: number[], compact = false): string {
  if (!Number.isFinite(n)) return '—'
  const lo = Math.min(...ticks)
  const hi = Math.max(...ticks)
  const span = Math.max(hi - lo, Number.MIN_VALUE)
  const step = span / Math.max(1, ticks.length - 1)
  const abs = Math.abs(n)
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(compact ? 1 : 2)}M`
  if (abs >= 10_000) return `${(n / 1_000).toFixed(compact ? 1 : 2)}K`
  if (abs >= 1000) return compact ? `${(n / 1000).toFixed(1)}K` : n.toFixed(0)
  if (step >= 10) return n.toFixed(0)
  if (step >= 1) return compact ? n.toFixed(0) : n.toFixed(1).replace(/\.0$/, '')
  if (step >= 0.1) return n.toFixed(compact ? 1 : 2).replace(/\.?0+$/, '') || '0'
  const decimals = Math.min(compact ? 4 : 8, Math.max(compact ? 1 : 2, Math.ceil(-Math.log10(step)) + (compact ? 0 : 1)))
  const fixed = n.toFixed(decimals)
  return fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '') || '0'
}

function alignSeriesPair(a: number[], b: number[]): [number[], number[]] {
  const n = Math.min(a.length, b.length)
  if (n < 2) return [a, b]
  return [a.slice(-n), b.slice(-n)]
}

function series(seed: number, points: number, drift: number, vol: number): number[] {
  let x = seed % 997 || 17
  let v = 50 + (seed % 40)
  const out: number[] = []
  for (let i = 0; i < points; i++) {
    x = (x * 48271) % 0x7fffffff
    const r = (x / 0x7fffffff) * 2 - 1
    v = Math.max(4, v + drift + r * vol)
    out.push(v)
  }
  return out
}

function pathFromSeries(
  values: number[],
  w: number,
  h: number,
  rangeMin?: number,
  rangeMax?: number,
): string {
  if (values.length < 2) return ''
  const min = rangeMin ?? Math.min(...values)
  const max = rangeMax ?? Math.max(...values)
  const span = Math.max(Math.abs(max - min), Math.abs(max) * 1e-12, 1e-15)
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w
      const y = h - ((v - min) / span) * (h * 0.82) - h * 0.06
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`
    })
    .join(' ')
}

function seriesRange(seriesList: number[][]): { min: number; max: number } {
  const flat = seriesList.flat().filter((n) => Number.isFinite(n))
  if (flat.length === 0) return { min: 0, max: 1 }
  const min = Math.min(...flat)
  const max = Math.max(...flat)
  if (Math.abs(max - min) < Math.max(Math.abs(max) * 1e-12, 1e-15)) {
    const pad = Math.max(Math.abs(min) * 0.1, 1e-6)
    return { min: min - pad, max: max + pad }
  }
  return { min, max }
}

function parseLogTime(o: Record<string, unknown>): number {
  const timeRaw = o.time
  if (typeof timeRaw === 'string') {
    const parsed = Date.parse(timeRaw)
    if (Number.isFinite(parsed)) return parsed
  } else if (typeof timeRaw === 'number' && Number.isFinite(timeRaw)) {
    return timeRaw > 1e12 ? timeRaw : timeRaw * 1000
  }
  return Date.now()
}

function fmtAxisTime(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const yyyy = d.getUTCFullYear()
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0')
  // time, day, month, year
  return `${hh}:${mm} ${dd}.${mo}.${yyyy}`
}

function formatApiError(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    const code = typeof o.code === 'string' ? o.code : ''
    if (code === 'promocode_missing') return 'Promocode is required'
    if (code === 'promocode_invalid') return 'Invalid promocode'
    if (code === 'promocode_exhausted') return 'Promocode exhausted'
    if (typeof o.detail === 'string') return o.detail
    if (typeof o.error === 'string') return o.error
    if (typeof o.message === 'string') return o.message
  }
  if (status === 402) return 'Payment required — use free (dev), promocode, or x402'
  return `Request failed (${status})`
}

function buildDualAxisPlot(args: {
  kind: ReelKind
  seed: number
  leftSeries?: number[]
  rightSeries?: number[]
  leftStroke?: string
  rightStroke?: string
  chartW?: number
  chartH?: number
  dual: boolean
  tickCount?: number
}) {
  const chartW = args.chartW ?? 240
  const chartH = args.chartH ?? 128
  const tickCount = args.tickCount ?? 4
  const kind = args.kind
  const leftColor =
    args.leftStroke ||
    (kind === 'inventory' ? '#38bdf8' : kind === 'yield' ? '#4ade80' : '#ff69b4')
  const rightColor =
    args.rightStroke || (kind === 'inventory' ? '#a5b4fc' : kind === 'yield' ? '#fbbf24' : '#ff8ac8')
  const leftFallback = series(
    args.seed * 31 + kind.length * 13,
    28,
    kind === 'inventory' ? -0.15 : kind === 'yield' ? 0.2 : 0.15,
    kind === 'inventory' ? 4.1 : kind === 'yield' ? 4.5 : 2.8,
  )
  const rightFallback = series(
    args.seed * 31 + 97 + kind.length * 13,
    28,
    kind === 'inventory' ? 0.35 : kind === 'yield' ? -0.25 : -0.2,
    kind === 'inventory' ? 3.2 : kind === 'yield' ? 3.8 : 3.4,
  )
  const leftRaw = Array.isArray(args.leftSeries)
    ? args.leftSeries.map((v) => Number(v)).filter((n) => Number.isFinite(n))
    : []
  const rightRaw = Array.isArray(args.rightSeries)
    ? args.rightSeries.map((v) => Number(v)).filter((n) => Number.isFinite(n))
    : []

  let left: number[]
  let right: number[]
  if (!args.dual) {
    left =
      leftRaw.length >= 2
        ? leftRaw
        : rightRaw.length >= 2
          ? rightRaw
          : leftFallback
    right = left
  } else if (leftRaw.length >= 2 && rightRaw.length >= 2) {
    ;[left, right] = alignSeriesPair(leftRaw, rightRaw)
  } else if (leftRaw.length >= 2) {
    left = leftRaw
    right = Array.from({ length: leftRaw.length }, () => rightRaw[rightRaw.length - 1] ?? 0)
  } else if (rightRaw.length >= 2) {
    right = rightRaw
    left = Array.from({ length: rightRaw.length }, () => leftRaw[leftRaw.length - 1] ?? 0)
  } else {
    left = leftFallback
    right = rightFallback
  }

  const leftRawRange = seriesRange([left])
  const rightRawRange = seriesRange([right])
  const leftAxis = niceAxis(leftRawRange.min, leftRawRange.max, tickCount)
  const rightAxis = args.dual
    ? niceAxis(rightRawRange.min, rightRawRange.max, tickCount)
    : leftAxis

  return {
    chartW,
    chartH,
    leftRange: { min: leftAxis.min, max: leftAxis.max },
    rightRange: { min: rightAxis.min, max: rightAxis.max },
    leftTicks: leftAxis.ticks,
    rightTicks: rightAxis.ticks,
    leftPath: {
      stroke: leftColor,
      d: pathFromSeries(left, chartW, chartH, leftAxis.min, leftAxis.max),
    },
    rightPath: args.dual
      ? {
          stroke: rightColor,
          d: pathFromSeries(right, chartW, chartH, rightAxis.min, rightAxis.max),
        }
      : null,
  }
}

function DualAxisPlotView({
  plot,
  dual,
  dashedRight,
  className,
  compactAxis = false,
}: {
  plot: ReturnType<typeof buildDualAxisPlot>
  dual: boolean
  dashedRight?: boolean
  className?: string
  compactAxis?: boolean
}) {
  const { chartW, chartH, leftPath, rightPath, leftTicks, rightTicks, leftRange, rightRange } = plot
  return (
    <div
      className={`backslot-pro-chart-plot${dual ? ' is-dual-axis' : ' is-single-axis'}${className ? ` ${className}` : ''}`}
    >
      <div className="backslot-pro-chart-y is-left" aria-hidden="true">
        {[...leftTicks].reverse().map((t, i) => (
          <span key={`L-${t}-${i}`} className="backslot-pro-chart-y-tick is-quote">
            {fmtAxisTick(t, leftTicks, compactAxis)}
          </span>
        ))}
      </div>
      <div className="backslot-pro-chart-canvas">
        <svg
          className="backslot-pro-chart-svg"
          viewBox={`0 0 ${chartW} ${chartH}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`chart ${fmtAxisTick(leftRange.min, leftTicks, compactAxis)}–${fmtAxisTick(leftRange.max, leftTicks, compactAxis)}`}
        >
          {leftTicks.map((t, i) => {
            const span = Math.max(leftRange.max - leftRange.min, Number.MIN_VALUE)
            const y = chartH - ((t - leftRange.min) / span) * (chartH * 0.82) - chartH * 0.06
            return (
              <line
                key={`g-${i}`}
                x1={0}
                x2={chartW}
                y1={y}
                y2={y}
                className="backslot-pro-chart-grid"
              />
            )
          })}
          {leftPath.d ? (
            <path
              d={leftPath.d}
              fill="none"
              stroke={leftPath.stroke}
              strokeWidth="2.25"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {dual && rightPath?.d ? (
            <path
              d={rightPath.d}
              fill="none"
              stroke={rightPath.stroke}
              strokeWidth="2.25"
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray={dashedRight ? '5 3' : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
      </div>
      {dual ? (
        <div className="backslot-pro-chart-y is-right" aria-hidden="true">
          {[...rightTicks].reverse().map((t, i) => (
            <span key={`R-${t}-${i}`} className="backslot-pro-chart-y-tick is-base">
              {fmtAxisTick(t, rightTicks, compactAxis)}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ReelChart({
  kind,
  seed,
  spinning,
  frames,
  valuePrimary,
  valueSecondary,
  valueUnit,
  valueLines,
  leftSeries,
  rightSeries,
  leftStroke,
  rightStroke,
}: {
  kind: ReelKind
  seed: number
  spinning: boolean
  frames?: ReelFrame[]
  valuePrimary?: string
  valueSecondary?: string
  valueUnit?: string
  /** Equal-weight overlay lines (inventory base/quote, yield pnl_quote/pnl_base). */
  valueLines?: { text: string; unit?: string }[]
  leftSeries?: number[]
  rightSeries?: number[]
  leftStroke?: string
  rightStroke?: string
}) {
  const strips = useMemo(() => {
    // Arcade reels: one line only (primary / left series).
    const strokeFor = () =>
      leftStroke ||
      (kind === 'inventory' ? '#38bdf8' : kind === 'yield' ? '#4ade80' : '#ff69b4')

    if (Array.isArray(leftSeries) && leftSeries.length >= 2) {
      return [{ stroke: strokeFor(), d: pathFromSeries(leftSeries, 120, 72) }]
    }
    if (frames && frames.length > 0) {
      const f = frames[0]
      return [{ stroke: f.stroke || strokeFor(), d: pathFromSeries(f.series, 120, 72) }]
    }
    const configs: Record<ReelKind, { drift: number; vol: number; stroke: string }> = {
      inventory: { drift: 0.35, vol: 3.2, stroke: '#7dd3fc' },
      yield: { drift: 0.2, vol: 4.5, stroke: '#22c55e' },
      spot: { drift: 0.15, vol: 2.8, stroke: '#ff69b4' },
    }
    const c = configs[kind]
    return [
      {
        stroke: c.stroke,
        d: pathFromSeries(series(seed * 31 + kind.length * 13, 28, c.drift, c.vol), 120, 72),
      },
    ]
  }, [kind, seed, frames, leftSeries, leftStroke])

  const settledOverlay = !spinning && strips.length > 0

  return (
    <div className="backslot-reel-body">
      <div className={`backslot-reel-window${spinning ? ' is-spinning' : ''}`}>
        {settledOverlay ? (
          <svg
            className="backslot-reel-frame"
            viewBox="0 0 120 72"
            preserveAspectRatio="none"
            aria-hidden
          >
            {strips.map((s, i) => (
              <path
                key={i}
                d={s.d}
                fill="none"
                stroke={s.stroke}
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
          </svg>
        ) : (
          <div
            className="backslot-reel-strip"
            style={{ animationDuration: spinning ? `${1.1 + (seed % 3) * 0.25}s` : undefined }}
          >
            {strips.map((s, i) => (
              <svg key={i} className="backslot-reel-frame" viewBox="0 0 120 72" preserveAspectRatio="none" aria-hidden>
                <path d={s.d} fill="none" stroke={s.stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
              </svg>
            ))}
            <svg className="backslot-reel-frame" viewBox="0 0 120 72" preserveAspectRatio="none" aria-hidden>
              <path d={strips[0]?.d ?? ''} fill="none" stroke={strips[0]?.stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
          </div>
        )}
      </div>
      {valueLines && valueLines.length > 0 ? (
        <div
          className={`backslot-reel-value backslot-reel-value--${kind} is-peer-lines`}
          aria-live="polite"
        >
          {valueLines.map((line, i) => (
            <span key={i} className="backslot-reel-value-line">
              {line.text}
              {line.unit ? <span className="backslot-reel-value-unit">{line.unit}</span> : null}
            </span>
          ))}
        </div>
      ) : valuePrimary ? (
        <div className={`backslot-reel-value backslot-reel-value--${kind}`} aria-live="polite">
          <span className="backslot-reel-value-main">
            {valuePrimary}
            {valueUnit ? <span className="backslot-reel-value-unit">{valueUnit}</span> : null}
          </span>
          {valueSecondary ? <span className="backslot-reel-value-sub">{valueSecondary}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/** Flat chart panel for PRO mode: dual series, left=quote / right=base. */
function ProChart({
  kind,
  seed,
  leftSeries,
  rightSeries,
  leftStroke,
  rightStroke,
  valueLines,
}: {
  kind: Exclude<ReelKind, 'spot'>
  seed: number
  leftSeries?: number[]
  rightSeries?: number[]
  leftStroke?: string
  rightStroke?: string
  valueLines?: { text: string; unit?: string; label?: string }[]
}) {
  const plot = useMemo(
    () =>
      buildDualAxisPlot({
        kind,
        seed,
        leftSeries,
        rightSeries,
        leftStroke,
        rightStroke,
        dual: true,
        chartW: 240,
        chartH: 128,
      }),
    [kind, seed, leftSeries, rightSeries, leftStroke, rightStroke],
  )

  const metricLabels =
    kind === 'inventory' ? (['Quote', 'Base'] as const) : (['Quote PnL', 'Base PnL'] as const)

  return (
    <div className="backslot-pro-chart">
      <DualAxisPlotView plot={plot} dual dashedRight={kind === 'yield'} />
      {valueLines && valueLines.length > 0 ? (
        <div className={`backslot-pro-metrics backslot-pro-metrics--${kind}`} aria-live="polite">
          {valueLines.map((line, i) => (
            <div key={i} className={`backslot-pro-metric is-${i === 0 ? 'quote' : 'base'}`}>
              <span className="backslot-pro-metric-label">
                {line.label || metricLabels[i] || 'Value'}
              </span>
              <span className="backslot-pro-metric-value">
                {line.text}
                {line.unit ? <span className="backslot-pro-metric-unit">{line.unit}</span> : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function commitAmountDraft(raw: string, min: number, max: number, decimals: number): number {
  const cleaned = raw.replace(/,/g, '').trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '-') return min
  const n = Number(cleaned)
  if (!Number.isFinite(n)) return min
  return Number(clampNum(n, min, max).toFixed(decimals))
}

type ArcadeRisk = 'low' | 'med' | 'high'

const ARCADE_RISK_LEVELS: readonly { id: ArcadeRisk; label: string; top: string }[] = [
  { id: 'high', label: 'high\nrisk', top: 'calc(0.78rem + 2px)' },
  { id: 'med', label: 'half\nrisk', top: '50%' },
  { id: 'low', label: 'low\nrisk', top: 'calc(100% - 0.78rem - 2px)' },
]

function riskFromPointerY(clientY: number, track: HTMLElement): ArcadeRisk {
  const rect = track.getBoundingClientRect()
  const t = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5
  if (t < 0.33) return 'high'
  if (t < 0.66) return 'med'
  return 'low'
}

function ArcadeRiskFader({
  value,
  onChange,
  disabled,
}: {
  value: ArcadeRisk
  onChange: (next: ArcadeRisk) => void
  disabled?: boolean
}) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)

  const applyFromEvent = useCallback(
    (clientY: number) => {
      const track = trackRef.current
      if (!track) return
      onChange(riskFromPointerY(clientY, track))
    },
    [onChange],
  )

  useEffect(() => {
    if (disabled) return
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current) return
      applyFromEvent(e.clientY)
    }
    const onUp = () => {
      draggingRef.current = false
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [applyFromEvent, disabled])

  const knobTop = ARCADE_RISK_LEVELS.find((l) => l.id === value)?.top ?? '50%'

  return (
    <div
      className={`backslot-risk-fader${disabled ? ' is-disabled' : ''}`}
      role="slider"
      aria-label="Risk level"
      aria-valuemin={0}
      aria-valuemax={2}
      aria-valuenow={value === 'low' ? 0 : value === 'med' ? 1 : 2}
      aria-valuetext={
        value === 'low' ? 'low risk' : value === 'med' ? 'half risk' : 'high risk'
      }
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={(e) => {
        if (disabled) return
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault()
          onChange(value === 'low' ? 'med' : 'high')
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
          e.preventDefault()
          onChange(value === 'high' ? 'med' : 'low')
        } else if (e.key === 'Home') {
          e.preventDefault()
          onChange('high')
        } else if (e.key === 'End') {
          e.preventDefault()
          onChange('low')
        }
      }}
    >
      <div className="backslot-risk-fader-labels" aria-hidden>
        {ARCADE_RISK_LEVELS.map((level) => (
          <button
            key={level.id}
            type="button"
            className={`backslot-risk-fader-label is-${level.id}${
              value === level.id ? ' is-active' : ''
            }`}
            style={{ top: level.top }}
            disabled={disabled}
            tabIndex={-1}
            onClick={() => onChange(level.id)}
          >
            {level.label}
          </button>
        ))}
      </div>
      <div
        ref={trackRef}
        className="backslot-risk-fader-well"
        onPointerDown={(e) => {
          if (disabled) return
          e.preventDefault()
          draggingRef.current = true
          ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
          applyFromEvent(e.clientY)
        }}
      >
        <span className="backslot-risk-fader-ticks" aria-hidden>
          {Array.from({ length: 11 }, (_, i) => (
            <span key={i} className="backslot-risk-fader-tick" />
          ))}
        </span>
        <span className="backslot-risk-fader-slot" aria-hidden />
        <span
          className="backslot-risk-fader-knob"
          style={{ top: knobTop }}
          aria-hidden
        >
          <span className="backslot-risk-fader-knob-line" />
        </span>
      </div>
    </div>
  )
}

function StepperField({
  label,
  value,
  onChange,
  step,
  min = 0,
  max = 1e12,
  decimals = 2,
  disabled,
  asset,
  assets,
  assetIcons,
  onAssetChange,
  variant = 'arcade',
}: {
  label: string
  value: number
  onChange: (n: number) => void
  step: number
  min?: number
  max?: number
  decimals?: number
  disabled?: boolean
  asset: string
  assets: string[]
  assetIcons?: Record<string, string>
  onAssetChange: (a: string) => void
  variant?: BackslotMode
}) {
  const isProField = variant === 'pro'
  const [menuOpen, setMenuOpen] = useState(false)
  const [assetQuery, setAssetQuery] = useState('')
  const [amountFocused, setAmountFocused] = useState(false)
  const [amountDraft, setAmountDraft] = useState(() => fmt(value, decimals))
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const filteredAssets = useMemo(() => {
    const q = normalizeAssetSym(assetQuery)
    if (!q) return assets
    return assets.filter((a) => a.includes(q))
  }, [assetQuery, assets])

  useEffect(() => {
    if (!amountFocused) setAmountDraft(fmt(value, decimals))
  }, [amountFocused, value, decimals])

  useEffect(() => {
    if (!menuOpen) return
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) {
      setAssetQuery('')
      return
    }
    const id = window.requestAnimationFrame(() => searchRef.current?.focus())
    return () => window.cancelAnimationFrame(id)
  }, [menuOpen])

  const applyAmount = (n: number) => {
    onChange(clampNum(Number(n.toFixed(decimals)), min, max))
  }

  const rollRandom = () => {
    const next = clampNum(randomAmount(asset, decimals), min, max)
    applyAmount(next)
    setAmountDraft(fmt(next, decimals))
  }

  return (
    <div className={`backslot-field${isProField ? ' is-pro-field' : ''}`}>
      <div className="backslot-field-label-row">
        <span className="backslot-field-label">{label}</span>
      </div>
      <div className={`backslot-field-row${isProField ? ' is-pro-row' : ' is-arcade-row'}`}>
        {!isProField ? (
          <button
            type="button"
            className="backslot-step-btn backslot-step-btn--die"
            disabled={disabled}
            onClick={rollRandom}
            aria-label={`Fill random ${asset} amount`}
            title={`Random ${asset} amount`}
          >
            <svg className="backslot-amount-random-die" viewBox="0 0 32 32" aria-hidden="true">
              <path
                className="die-face-top"
                d="M16 3.2 L27.2 9.2 L16 15.2 L4.8 9.2 Z"
              />
              <path
                className="die-face-left"
                d="M4.8 9.2 L16 15.2 L16 27.8 L4.8 21.8 Z"
              />
              <path
                className="die-face-right"
                d="M16 15.2 L27.2 9.2 L27.2 21.8 L16 27.8 Z"
              />
              <circle className="die-pip" cx="16" cy="9.2" r="1.15" />
              <circle className="die-pip" cx="9.6" cy="14.8" r="1.05" />
              <circle className="die-pip" cx="12.4" cy="18.6" r="1.05" />
              <circle className="die-pip" cx="15.2" cy="22.4" r="1.05" />
              <circle className="die-pip die-pip-bright" cx="20.8" cy="14.8" r="1.05" />
              <circle className="die-pip die-pip-bright" cx="23.6" cy="18.6" r="1.05" />
            </svg>
          </button>
        ) : null}
        <div className="backslot-amount-input-wrap">
          <input
            className="backslot-field-input"
            type="text"
            inputMode="decimal"
            disabled={disabled}
            value={amountFocused ? amountDraft : fmt(value, decimals)}
            onFocus={() => {
              setAmountFocused(true)
              setAmountDraft(String(value))
            }}
            onBlur={() => {
              const next = commitAmountDraft(amountDraft, min, max, decimals)
              applyAmount(next)
              setAmountDraft(fmt(next, decimals))
              setAmountFocused(false)
            }}
            onChange={(e) => {
              const raw = e.target.value.replace(/,/g, '')
              if (raw !== '' && !/^\d*\.?\d*$/.test(raw)) return
              setAmountDraft(raw)
              if (raw === '' || raw === '.') return
              const n = Number(raw)
              if (!Number.isFinite(n)) return
              onChange(clampNum(n, min, max))
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur()
              }
            }}
          />
          {isProField ? (
            <button
              type="button"
              className="backslot-amount-random-btn is-pro"
              disabled={disabled}
              onClick={rollRandom}
              aria-label={`Sample ${asset} amount`}
              title={`Sample ${asset} amount`}
            >
              <svg
                className="backslot-amount-sample-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 12a8 8 0 0 1 14.2-5.1" />
                <path d="M18.5 4.5V9H14" />
                <path d="M20 12a8 8 0 0 1-14.2 5.1" />
                <path d="M5.5 19.5V15H10" />
              </svg>
            </button>
          ) : null}
        </div>
        <div
          className={`backslot-asset-select-wrap${menuOpen ? ' is-open' : ''}`}
          ref={menuRef}
        >
          <button
            type="button"
            className="backslot-asset-select"
            disabled={disabled}
            aria-label={`${label} asset: ${asset}`}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => {
              if (!disabled) setMenuOpen((o) => !o)
            }}
          >
            <AssetIcon symbol={asset} icons={assetIcons} />
            <span className="backslot-asset-select-label">{asset}</span>
            <GraiUiCaret className="backslot-asset-select-caret" />
          </button>
          {menuOpen ? (
            <div className="backslot-asset-list" role="listbox" aria-label={`${label} asset`}>
              <div className="backslot-asset-list-search">
                <input
                  ref={searchRef}
                  className="backslot-asset-list-search-input"
                  type="text"
                  value={assetQuery}
                  placeholder="Search…"
                  aria-label={`Search ${label} assets`}
                  onChange={(e) => setAssetQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      setMenuOpen(false)
                    } else if (e.key === 'Enter' && filteredAssets[0]) {
                      e.preventDefault()
                      onAssetChange(filteredAssets[0])
                      setMenuOpen(false)
                    }
                  }}
                />
              </div>
              <div className="backslot-asset-list-scroll">
                {filteredAssets.length === 0 ? (
                  <div className="backslot-asset-list-empty">No matches</div>
                ) : (
                  filteredAssets.map((a) => (
                    <button
                      key={a}
                      type="button"
                      role="option"
                      aria-selected={asset === a}
                      className={`backslot-asset-list-item${asset === a ? ' is-active' : ''}`}
                      onClick={() => {
                        onAssetChange(a)
                        setMenuOpen(false)
                      }}
                    >
                      <AssetIcon symbol={a} size={18} icons={assetIcons} />
                      {a}
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default function BackslotPage() {
  const {
    openChainSelector,
    warmEvmStack,
    isEvmStackReady,
    setEvmChain,
    setSelectedChainType,
    selectedChainType,
    evmChain,
  } = useWalletContext()
  const activeWallet = useActiveWallet()
  const solanaWallet = useSolanaWallet()
  const evmWallet = useEvmWallet()
  const { walletClient } = useEvmWalletClient()
  const isEvmConnected = evmWallet.isConnected
  const evmAccountAddress = evmWallet.address
  const chainId = evmWallet.chainId
  const switchChain = evmWallet.switchToChain

  useEffect(() => {
    warmEvmStack()
  }, [warmEvmStack])

  /** Last completed UTC day — today has incomplete klines and can stall the grind. */
  const yesterday = useMemo(() => {
    const d = new Date()
    d.setUTCDate(d.getUTCDate() - 1)
    return d.toISOString().slice(0, 10)
  }, [])
  const defaultFrom = useMemo(() => {
    const d = new Date()
    d.setUTCDate(d.getUTCDate() - 2)
    return d.toISOString().slice(0, 10)
  }, [])

  const apiOrigin = useMemo(
    () => stripTrailingSlash(import.meta.env.DEV ? BACKTEST_API_URL_DEV : BACKTEST_API_URL_PROD),
    [],
  )

  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(yesterday)
  /** Period shown on reels/timebar while a session is live (independent of form edits). */
  const [activeFrom, setActiveFrom] = useState(defaultFrom)
  const [activeTo, setActiveTo] = useState(yesterday)
  const [baseAmt, setBaseAmt] = useState(0.1)
  const [quoteAmt, setQuoteAmt] = useState(100)
  const [baseAssets, setBaseAssets] = useState<string[]>([...DEFAULT_BASE_ASSETS])
  const [quoteAssets, setQuoteAssets] = useState<string[]>([...DEFAULT_QUOTE_ASSETS])
  const [assetIcons, setAssetIcons] = useState<Record<string, string>>({})
  const [baseAsset, setBaseAsset] = useState<string>(DEFAULT_BASE_ASSETS[0])
  const [quoteAsset, setQuoteAsset] = useState<string>(DEFAULT_QUOTE_ASSETS[1])
  /** Snapshot of the live run for the LIVE controls tab (NEW keeps editable draft). */
  const [liveBaseAmt, setLiveBaseAmt] = useState(0.1)
  const [liveQuoteAmt, setLiveQuoteAmt] = useState(100)
  const [liveBaseAsset, setLiveBaseAsset] = useState<string>(DEFAULT_BASE_ASSETS[0])
  const [liveQuoteAsset, setLiveQuoteAsset] = useState<string>(DEFAULT_QUOTE_ASSETS[1])
  /** LIVE = current run params; NEW = next enqueue draft. Hidden when no live run. */
  const [controlsTab, setControlsTab] = useState<'live' | 'new'>('new')
  const mode: BackslotMode = 'arcade'
  const isPro = false
  /** Arcade belly: false = motto board, true = params face (default). */
  const [arcadeBellyFlipped, setArcadeBellyFlipped] = useState(true)
  const [arcadeRisk, setArcadeRisk] = useState<ArcadeRisk>('med')
  const bellySwapRef = useRef<HTMLDivElement | null>(null)
  const prismFrontBodyRef = useRef<HTMLDivElement | null>(null)

  const [running, setRunning] = useState(false)
  const [spinning, setSpinning] = useState(false)
  /** Button phases after Pay / Top up: spin reels → setup → idle label again. */
  const [payPhase, setPayPhase] = useState<'idle' | 'spinning' | 'setting_up'>('idle')
  const [spinSeed, setSpinSeed] = useState(1)
  const [reels, setReels] = useState<BackslotReels>({})
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [queueId, setQueueId] = useState<string | null>(null)
  const [nextTopUp, setNextTopUp] = useState(0)
  const [canTopUp, setCanTopUp] = useState(false)
  const [payMethod, setPayMethod] = useState<PayMethod>('x402')
  const [payMenuOpen, setPayMenuOpen] = useState(false)
  const [promocode, setPromocode] = useState(import.meta.env.DEV ? 'BACKSLOT' : '')
  const [showX402NetworkSwitch, setShowX402NetworkSwitch] = useState(false)
  const [payError, setPayError] = useState('')
  const [usdcShortfall, setUsdcShortfall] = useState<{ have: string; need: string } | null>(null)
  const [liveBase, setLiveBase] = useState<number | null>(null)
  const [liveQuote, setLiveQuote] = useState<number | null>(null)
  const [liveSpot, setLiveSpot] = useState<number | null>(null)
  const [livePnlQuote, setLivePnlQuote] = useState<number | null>(null)
  const [livePnlBase, setLivePnlBase] = useState<number | null>(null)
  const [liveSimTime, setLiveSimTime] = useState<number | null>(null)
  const payMethodWrapRef = useRef<HTMLDivElement>(null)

  const timebarFrom = running ? activeFrom : from
  const timebarTo = running ? activeTo : to
  const periodStartMs = useMemo(() => Date.parse(`${timebarFrom}T00:00:00Z`), [timebarFrom])
  const periodEndMs = useMemo(() => Date.parse(`${timebarTo}T23:59:59.999Z`), [timebarTo])
  const timeBar = useMemo(() => {
    const start = periodStartMs
    const end = periodEndMs
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      return { pct: 0, startLabel: '', endLabel: '' }
    }
    const now = liveSimTime != null && Number.isFinite(liveSimTime) ? liveSimTime : start
    const clamped = Math.min(end, Math.max(start, now))
    const pct = ((clamped - start) / (end - start)) * 100
    return {
      pct,
      startLabel: fmtAxisTime(start),
      endLabel: fmtAxisTime(end),
    }
  }, [periodStartMs, periodEndMs, liveSimTime])

  const canEditStake = true
  /** Keep LIVE/NEW + queue meta mounted while they fade out after a run ends. */
  const [sessionChromeMounted, setSessionChromeMounted] = useState(false)
  const [sessionChromeOpen, setSessionChromeOpen] = useState(false)
  const viewingLive = running && sessionChromeOpen && controlsTab === 'live'
  const controlsEditable = canEditStake && !viewingLive
  const ctrlFrom = viewingLive ? activeFrom : from
  const ctrlTo = viewingLive ? activeTo : to
  const ctrlBaseAmt = viewingLive ? liveBaseAmt : baseAmt
  const ctrlQuoteAmt = viewingLive ? liveQuoteAmt : quoteAmt
  const ctrlBaseAsset = viewingLive ? liveBaseAsset : baseAsset
  const ctrlQuoteAsset = viewingLive ? liveQuoteAsset : quoteAsset
  const payBusy = payPhase !== 'idle'

  useEffect(() => {
    if (running) setControlsTab('live')
    else setControlsTab('new')
  }, [running])

  useEffect(() => {
    const EXIT_MS = 380
    if (running) {
      setSessionChromeMounted(true)
      const enterId = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => setSessionChromeOpen(true))
      })
      return () => window.cancelAnimationFrame(enterId)
    }
    setSessionChromeOpen(false)
    const exitId = window.setTimeout(() => setSessionChromeMounted(false), EXIT_MS)
    return () => window.clearTimeout(exitId)
  }, [running])

  useEffect(() => {
    const loadSymbols = async () => {
      try {
        const response = await fetch(`${apiOrigin}/symbols`)
        if (!response.ok) return
        const payload = (await response.json()) as ApiSymbols
        const nextBaseAssets = normalizeSymbolList(payload.base_assets)
        const nextQuoteAssets = normalizeSymbolList(payload.quote_assets)
        if (nextBaseAssets.length > 0) {
          setBaseAssets(nextBaseAssets)
          setBaseAsset((prev) => (nextBaseAssets.includes(prev) ? prev : nextBaseAssets[0]))
        }
        if (nextQuoteAssets.length > 0) {
          setQuoteAssets(nextQuoteAssets)
          setQuoteAsset((prev) => (nextQuoteAssets.includes(prev) ? prev : nextQuoteAssets[0]))
        }
        const rawIcons = payload.icons
        if (rawIcons && typeof rawIcons === 'object' && !Array.isArray(rawIcons)) {
          const nextIcons: Record<string, string> = {}
          for (const [key, value] of Object.entries(rawIcons as Record<string, unknown>)) {
            const symbol = normalizeAssetSym(key)
            const url = typeof value === 'string' ? value.trim() : ''
            if (!symbol || !url) continue
            nextIcons[symbol] = url.startsWith('http')
              ? url
              : `${apiOrigin}${url.startsWith('/') ? url : `/${url}`}`
          }
          if (Object.keys(nextIcons).length > 0) setAssetIcons(nextIcons)
        }
      } catch {
        // Keep default symbol lists when symbols endpoint is unavailable.
      }
    }
    void loadSymbols()
  }, [apiOrigin])

  const periodDays = useMemo(() => {
    const start = Date.parse(`${from}T00:00:00Z`)
    const end = Date.parse(`${to}T00:00:00Z`)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 1
    return Math.max(1, Math.round((end - start) / 86_400_000) + 1)
  }, [from, to])
  const playBidUsdc = Math.max(MIN_PLAY_BID_USDC, periodDays)
  /** Top-up CTA only on LIVE tab; NEW tab keeps enqueue/play payment. */
  const liveTopUpAvailable =
    running && controlsTab === 'live' && canTopUp && nextTopUp > 0
  /** Top-up payment/priority is flat $1; `nextTopUp` is only the stake chip in quote. */
  const topUpBidUsdc = MIN_PLAY_BID_USDC
  const chargeUsdc = liveTopUpAvailable ? topUpBidUsdc : playBidUsdc
  const promocodeAllowed = chargeUsdc === 1
  const liveTopUpAsset = liveQuoteAsset || quoteAsset

  const displayBase = liveBase ?? baseAmt
  const displayQuote = liveQuote ?? quoteAmt
  const displaySpot =
    liveSpot ??
    (displayBase > 1e-12 ? displayQuote / displayBase : displayQuote > 0 ? displayQuote : 0)
  const displayPnlQuote = livePnlQuote ?? 0
  const displayPnlBase = livePnlBase ?? 0
  const fmtSigned = (n: number, d: number) => {
    const v = Math.abs(n) < 1e-8 ? 0 : n
    return `${v >= 0 ? '+' : ''}${fmtCompact(v, d)}`
  }
  const inventoryLines = [
    { text: fmtCompact(displayQuote, 2), unit: quoteAsset, label: 'Quote' },
    { text: fmtCompact(displayBase, 4), unit: baseAsset, label: 'Base' },
  ]
  const yieldLines = [
    { text: fmtSigned(displayPnlQuote, 2), unit: quoteAsset, label: 'Quote PnL' },
    { text: fmtSigned(displayPnlBase, 4), unit: baseAsset, label: 'Base PnL' },
  ]
  const spotPrimary = fmtCompact(displaySpot, 2)

  useEffect(() => {
    if (!payMenuOpen) return
    const onDoc = (e: MouseEvent) => {
      if (!payMethodWrapRef.current?.contains(e.target as Node)) setPayMenuOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [payMenuOpen])

  useEffect(() => {
    if (!payError && !usdcShortfall) return
    const timer = window.setTimeout(() => {
      setPayError('')
      setUsdcShortfall(null)
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [payError, usdcShortfall])

  useEffect(() => {
    if (payMethod === 'promocode' && !promocodeAllowed) {
      setPayMethod('x402')
    }
  }, [payMethod, promocodeAllowed])

  const evmWalletNetwork = useMemo(() => (chainId ? `eip155:${chainId}` : null), [chainId])
  const preferSolanaPayment = useMemo(() => {
    if (payMethod !== 'x402') return false
    if (!solanaWallet.isConnected || !solanaWalletWalletSignerReady(solanaWallet.signTransaction)) {
      return false
    }
    if (solanaWallet.cluster !== 'mainnet-beta') return false
    if (
      (isEvmConnected || evmWallet.isConnected) &&
      isX402EvmChainId(chainId) &&
      activeWallet.chainType !== 'solana'
    ) {
      return false
    }
    if (activeWallet.chainType === 'solana') return true
    if (!(isEvmConnected || evmWallet.isConnected || activeWallet.chainType === 'evm')) return true
    return false
  }, [
    activeWallet.chainType,
    chainId,
    evmWallet.isConnected,
    isEvmConnected,
    payMethod,
    solanaWallet.cluster,
    solanaWallet.isConnected,
    solanaWallet.signTransaction,
  ])
  const walletNetwork = useMemo(() => {
    if (payMethod !== 'x402') return evmWalletNetwork
    if (preferSolanaPayment) return X402_SOLANA_MAINNET
    if (evmWalletNetwork && isX402EvmChainId(chainId)) return evmWalletNetwork
    if (solanaWallet.isConnected && solanaWallet.cluster === 'mainnet-beta') {
      return X402_SOLANA_MAINNET
    }
    if (isEvmConnected || evmWallet.isConnected || activeWallet.chainType === 'evm') {
      return `eip155:${X402_BASE_CHAIN_ID}`
    }
    return null
  }, [
    activeWallet.chainType,
    chainId,
    evmWallet.isConnected,
    evmWalletNetwork,
    isEvmConnected,
    payMethod,
    preferSolanaPayment,
    solanaWallet.cluster,
    solanaWallet.isConnected,
  ])

  const hasEvmSigner = Boolean(
    (isEvmConnected || evmWallet.isConnected || activeWallet.chainType === 'evm') &&
      (walletClient?.account?.address ||
        evmAccountAddress ||
        evmWallet.address ||
        (activeWallet.chainType === 'evm' ? activeWallet.address : '')),
  )
  const hasSvmSigner = Boolean(
    (solanaWallet.isConnected ||
      (activeWallet.isConnected && activeWallet.chainType === 'solana')) &&
      (solanaWallet.address ||
        solanaWallet.publicKey ||
        (activeWallet.chainType === 'solana' ? activeWallet.address : '')),
  )
  const hasSvmSignFn = solanaWalletWalletSignerReady(solanaWallet.signTransaction)
  const evmOnX402Network = hasEvmSigner && isX402EvmChainId(chainId)
  const svmOnX402Network = hasSvmSigner && solanaWallet.cluster === 'mainnet-beta'
  const x402NeedsEvmNetworkSwitch =
    payMethod === 'x402' && hasEvmSigner && !isX402EvmChainId(chainId)
  const x402NeedsSolanaMainnetSwitch =
    payMethod === 'x402' &&
    !hasEvmSigner &&
    !x402NeedsEvmNetworkSwitch &&
    solanaWallet.cluster !== 'mainnet-beta' &&
    (hasSvmSigner || selectedChainType === 'solana' || activeWallet.chainType === 'solana')
  const x402HasSupportedNetwork = evmOnX402Network || svmOnX402Network
  const x402PaymentReady =
    (evmOnX402Network && !!walletClient?.account?.address) || (svmOnX402Network && hasSvmSignFn)
  const walletConnecting =
    activeWallet.isConnecting ||
    evmWallet.isConnecting ||
    solanaWallet.isConnecting ||
    (payMethod === 'x402' &&
      !hasEvmSigner &&
      !hasSvmSigner &&
      !x402NeedsSolanaMainnetSwitch &&
      !isEvmStackReady)
  const needsWalletConnection =
    payMethod === 'x402' &&
    !hasEvmSigner &&
    !hasSvmSigner &&
    !walletConnecting &&
    !x402NeedsSolanaMainnetSwitch
  const x402NeedsNetworkSwitch =
    payMethod === 'x402' &&
    !needsWalletConnection &&
    !walletConnecting &&
    !x402NeedsSolanaMainnetSwitch &&
    (x402NeedsEvmNetworkSwitch ||
      (hasSvmSigner && !x402HasSupportedNetwork && !hasEvmSigner))
  const walletPreparing =
    payMethod === 'x402' &&
    !needsWalletConnection &&
    !x402NeedsNetworkSwitch &&
    !x402NeedsSolanaMainnetSwitch &&
    !x402PaymentReady &&
    !walletConnecting
  const showNetworkSwitchUi =
    payMethod === 'x402' && (x402NeedsNetworkSwitch || showX402NetworkSwitch)

  useEffect(() => {
    if (x402HasSupportedNetwork && showX402NetworkSwitch) {
      setShowX402NetworkSwitch(false)
    }
  }, [showX402NetworkSwitch, x402HasSupportedNetwork])

  const paidFetch = useMemo(() => {
    const canPayEvm = Boolean(evmOnX402Network && walletClient?.account?.address)
    const canPaySvm = Boolean(svmOnX402Network && hasSvmSignFn && solanaWallet.address)
    if (!canPayEvm && !canPaySvm) return null

    const preferSolanaForX402 = preferSolanaPayment && canPaySvm
    const client = new (x402Client as any)((_: number, accepts: Array<{ network?: string }>) => {
      const byNetwork = (prefix: string) =>
        accepts.filter((item) => typeof item.network === 'string' && item.network.startsWith(prefix))

      if (preferSolanaForX402) {
        const exactMainnet = accepts.find((item) => item.network === X402_SOLANA_MAINNET)
        if (exactMainnet) return exactMainnet
        const solanaAccepts = byNetwork('solana:')
        if (solanaAccepts.length > 0) return solanaAccepts[0]
      }

      if (walletNetwork?.startsWith('eip155:') || canPayEvm) {
        const exactEvm = walletNetwork
          ? accepts.find((item) => item.network === walletNetwork)
          : undefined
        if (exactEvm) return exactEvm
        if (typeof chainId === 'number') {
          const byChain = accepts.find((item) => item.network === `eip155:${chainId}`)
          if (byChain) return byChain
        }
        const exactBase = accepts.find((item) => item.network === `eip155:${X402_BASE_CHAIN_ID}`)
        if (exactBase) return exactBase
        const evmAccepts = byNetwork('eip155:')
        if (evmAccepts.length > 0) return evmAccepts[0]
      }

      if (canPaySvm) {
        const exactMainnet = accepts.find((item) => item.network === X402_SOLANA_MAINNET)
        if (exactMainnet) return exactMainnet
        const solanaAccepts = byNetwork('solana:')
        if (solanaAccepts.length > 0) return solanaAccepts[0]
      }

      return accepts[0]
    })
    ;(client as any).setSpendControls({ maxAmountPerPayment: false })
    if (canPayEvm && walletClient?.account) {
      const account = walletClient.account
      registerExactEvmScheme(client, {
        signer: {
          address: account.address,
          signTypedData: (typedData: Parameters<typeof walletClient.signTypedData>[0]) =>
            walletClient.signTypedData({
              ...typedData,
              account,
            }),
        } as any,
      })
    }
    if (canPaySvm && solanaWallet.address) {
      const solanaSignTransaction = solanaWallet.signTransaction
      const svmSigner = {
        address: solanaWallet.address,
        modifyAndSignTransactions: async (transactions: readonly any[]) => {
          return Promise.all(
            transactions.map(async (tx) => {
              const base64Wire = getBase64EncodedWireTransaction(tx)
              const web3Tx = VersionedTransaction.deserialize(Buffer.from(base64Wire, 'base64'))
              const signedWeb3Tx = await solanaSignTransaction!(web3Tx as any)
              return getTransactionDecoder().decode(signedWeb3Tx.serialize())
            }),
          )
        },
      }
      const rpcUrl =
        import.meta.env.VITE_SOLANA_MAINNET_RPC_URL ||
        import.meta.env.VITE_SOLANA_RPC_URL ||
        'https://api.mainnet-beta.solana.com'
      const svmScheme = new ExactSvmScheme(svmSigner as any, { rpcUrl })
      ;(client as any).register(X402_SOLANA_MAINNET, svmScheme)
      ;(client as any).register('solana:*', svmScheme)
    }
    return wrapFetchWithPayment(fetch, client)
  }, [
    chainId,
    evmOnX402Network,
    hasSvmSignFn,
    preferSolanaPayment,
    solanaWallet.address,
    solanaWallet.signTransaction,
    svmOnX402Network,
    walletClient,
    walletNetwork,
  ])

  const payNetworkDisplay = useMemo(() => {
    const network = walletNetwork
    if (network?.startsWith('solana:')) {
      return { name: 'Solana', kind: 'solana' as const }
    }
    const evmMatch = network ? /^eip155:(\d+)$/.exec(network) : null
    if (evmMatch) {
      const id = Number(evmMatch[1])
      const opt = X402_EVM_SWITCH_OPTIONS.find((o) => o.chainId === id)
      if (opt) return { name: opt.name, kind: 'evm' as const }
    }
    if (selectedChainType === 'solana' || preferSolanaPayment) {
      return { name: 'Solana', kind: 'solana' as const }
    }
    const fromHeader = X402_EVM_SWITCH_OPTIONS.find((o) => o.evmChain === evmChain)
    if (fromHeader) return { name: fromHeader.name, kind: 'evm' as const }
    return { name: 'Base', kind: 'evm' as const }
  }, [evmChain, preferSolanaPayment, selectedChainType, walletNetwork])

  const payNetworkHint =
    payMethod === 'x402' ? (
      <p className="backtest-pay-network-hint">
        {needsWalletConnection ? (
          <>
            <span className="backtest-pay-network-hint-name">onchain</span>, gasless tx
          </>
        ) : (
          <>
            on
            <span className="backtest-pay-network-hint-icon" aria-hidden="true">
              {payNetworkDisplay.kind === 'solana' ? (
                <SolanaClusterIcon clusterId="mainnet-beta" size={12} />
              ) : (
                <EvmChainListIcon name={payNetworkDisplay.name} />
              )}
            </span>
            <span className="backtest-pay-network-hint-name">{payNetworkDisplay.name},</span>
            gasless tx
          </>
        )}
      </p>
    ) : null

  const payUsdcLabel = (
    <span className="backtest-pay-btn-usdc-label">
      Pay {formatUsdcDisplay(chargeUsdc)}
      <BackslotUsdcTickerIcon size={14} />
      USDC
      <span className="backtest-pay-btn-days">
        · {periodDays} day{periodDays === 1 ? '' : 's'}
      </span>
    </span>
  )

  const liveTopUpLabel = (
    <span className="backtest-pay-btn-usdc-label">
      Top up × {fmt(nextTopUp, 2)} {liveTopUpAsset}
    </span>
  )

  const payButtonLabel: ReactNode = needsWalletConnection ? (
    <>
      <svg
        className="backtest-pay-btn-icon"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h13A2.5 2.5 0 0 1 21 8.5v7A2.5 2.5 0 0 1 18.5 18h-13A2.5 2.5 0 0 1 3 15.5v-7Z" />
        <path d="M15 12h6" />
        <circle cx="15.5" cy="12" r="1" fill="currentColor" stroke="none" />
      </svg>
      Connect Wallet
    </>
  ) : walletConnecting ? (
    'Connecting…'
  ) : x402NeedsSolanaMainnetSwitch ? (
    <span className="backtest-pay-btn-usdc-label">
      Switch to
      <SolanaClusterIcon clusterId="mainnet-beta" size={14} />
      mainnet
    </span>
  ) : x402NeedsNetworkSwitch ? (
    'Switch network'
  ) : walletPreparing ? (
    'Preparing wallet…'
  ) : liveTopUpAvailable ? (
    payMethod === 'promocode' && !promocodeAllowed ? (
      'Promocode: 1 USDC top-up only'
    ) : (
      liveTopUpLabel
    )
  ) : payMethod === 'promocode' ? (
    promocodeAllowed ? (isPro ? 'RUN BACKTEST' : 'PLAY BACKSLOT') : 'Promocode: 1 day only'
  ) : payMethod === 'free' ? (
    isPro ? 'RUN FREE' : 'PLAY FREE'
  ) : (
    payUsdcLabel
  )

  const usdcShortfallLabel = usdcShortfall ? (
    <span className="backtest-pay-btn-usdc-label">
      Your balance: {usdcShortfall.have} USDC. Required {usdcShortfall.need}
      <BackslotUsdcTickerIcon size={14} />
      USDC
    </span>
  ) : null

  const handleSwitchSolana = () => {
    setSelectedChainType('solana')
    solanaWallet.switchCluster('mainnet-beta')
  }

  const handleSwitchEvmNetwork = (option: (typeof X402_EVM_SWITCH_OPTIONS)[number]) => {
    setSelectedChainType('evm')
    setEvmChain(option.evmChain)
    void switchChain(option.chainId)
  }

  const invHistRef = useRef<number[]>([])
  const invQuoteHistRef = useRef<number[]>([])
  const yieldHistRef = useRef<number[]>([])
  const yieldBaseHistRef = useRef<number[]>([])
  const spotHistRef = useRef<number[]>([])
  const [proInvQuoteSeries, setProInvQuoteSeries] = useState<number[]>([])
  const [proInvBaseSeries, setProInvBaseSeries] = useState<number[]>([])
  const [proYieldQuoteSeries, setProYieldQuoteSeries] = useState<number[]>([])
  const [proYieldBaseSeries, setProYieldBaseSeries] = useState<number[]>([])
  const [proSpotSeries, setProSpotSeries] = useState<number[]>([])

  const resetProSeries = useCallback(() => {
    invHistRef.current = []
    invQuoteHistRef.current = []
    yieldHistRef.current = []
    yieldBaseHistRef.current = []
    spotHistRef.current = []
    setProInvQuoteSeries([])
    setProInvBaseSeries([])
    setProYieldQuoteSeries([])
    setProYieldBaseSeries([])
    setProSpotSeries([])
  }, [])
  const liveStreamActiveRef = useRef(false)
  const finishedSessionRef = useRef<string | null>(null)
  const pendingSessionsRef = useRef<BackslotSession[]>([])
  const runningRef = useRef(running)
  runningRef.current = running
  const queueIdRef = useRef<string | null>(queueId)
  queueIdRef.current = queueId
  const sessionIdRef = useRef<string | null>(sessionId)
  sessionIdRef.current = sessionId

  const liveRef = useRef({ base: 0, quote: 0, spot: 0 })
  const livePnlRef = useRef({ quote: 0, base: 0 })
  const spinSeedRef = useRef(spinSeed)
  spinSeedRef.current = spinSeed

  const notifyQueueChanged = useCallback(() => {
    window.dispatchEvent(new CustomEvent('backslot-queue-changed'))
  }, [])

  const fetchQueueItems = useCallback(async (): Promise<
    { id: string; status: string }[]
  > => {
    try {
      const params = new URLSearchParams({
        limit: '100',
        sort_by: 'priority',
        sort_order: 'desc',
      })
      const res = await fetch(`${apiOrigin}/queue?${params.toString()}`)
      if (!res.ok) return []
      const payload = (await res.json()) as unknown
      if (!Array.isArray(payload)) return []
      return payload
        .map((row) => {
          if (!row || typeof row !== 'object') return null
          const o = row as Record<string, unknown>
          const id = typeof o.id === 'string' ? o.id : ''
          const status = typeof o.status === 'string' ? o.status : ''
          if (!id || !status) return null
          return { id, status }
        })
        .filter((row): row is { id: string; status: string } => row != null)
    } catch {
      return []
    }
  }, [apiOrigin])

  const fetchBackslotByQueue = useCallback(
    async (qid: string): Promise<BackslotSession | null> => {
      try {
        const res = await fetch(`${apiOrigin}/backslot/by-queue/${encodeURIComponent(qid)}`)
        if (!res.ok) return null
        return (await res.json()) as BackslotSession
      } catch {
        return null
      }
    },
    [apiOrigin],
  )

  const pushLivePoint = useCallback(
    (
      base: number | null,
      quote: number | null,
      spot: number | null,
      pnlQuote: number | null,
      pnlBase: number | null,
      tMs: number,
    ) => {
      if (base != null) liveRef.current.base = base
      if (quote != null) liveRef.current.quote = quote
      if (spot != null && spot > 0) liveRef.current.spot = spot

      startTransition(() => {
        if (Number.isFinite(tMs)) setLiveSimTime(tMs)

        if (base != null) setLiveBase(base)
        if (quote != null) setLiveQuote(quote)
        if (base != null || quote != null) {
          invHistRef.current = [
            ...invHistRef.current.slice(-(REEL_POINTS - 1)),
            liveRef.current.base,
          ]
          invQuoteHistRef.current = [
            ...invQuoteHistRef.current.slice(-(REEL_POINTS - 1)),
            liveRef.current.quote,
          ]
          setProInvBaseSeries(invHistRef.current.slice())
          setProInvQuoteSeries(invQuoteHistRef.current.slice())
        }
        if (spot != null && spot > 0) {
          setLiveSpot(spot)
          spotHistRef.current = [...spotHistRef.current.slice(-(REEL_POINTS - 1)), spot]
          setProSpotSeries(spotHistRef.current.slice())
        }
        if (pnlQuote != null) {
          setLivePnlQuote(pnlQuote)
          livePnlRef.current.quote = pnlQuote
        }
        if (pnlBase != null) {
          setLivePnlBase(pnlBase)
          livePnlRef.current.base = pnlBase
        }
        if (pnlQuote != null || pnlBase != null) {
          yieldHistRef.current = [
            ...yieldHistRef.current.slice(-(REEL_POINTS - 1)),
            livePnlRef.current.quote,
          ]
          yieldBaseHistRef.current = [
            ...yieldBaseHistRef.current.slice(-(REEL_POINTS - 1)),
            livePnlRef.current.base,
          ]
          setProYieldQuoteSeries(yieldHistRef.current.slice())
          setProYieldBaseSeries(yieldBaseHistRef.current.slice())
        } else if (base != null || quote != null) {
          // Fallback yield proxy when Boss logs omit explicit pnl fields.
          const { base: b, quote: q, spot: p } = liveRef.current
          const total = b * (p > 0 ? p : 0) + q
          if (Number.isFinite(total)) {
            yieldHistRef.current = [...yieldHistRef.current.slice(-(REEL_POINTS - 1)), total]
            yieldBaseHistRef.current = [
              ...yieldBaseHistRef.current.slice(-(REEL_POINTS - 1)),
              livePnlRef.current.base,
            ]
            setProYieldQuoteSeries(yieldHistRef.current.slice())
            setProYieldBaseSeries(yieldBaseHistRef.current.slice())
          }
        }
        const seed = spinSeedRef.current
        setReels({
          inventory: { frames: framesFromPrimary('inventory', invHistRef.current, seed) },
          yield: { frames: framesFromPrimary('yield', yieldHistRef.current, seed + 3) },
          spot: { frames: framesFromPrimary('spot', spotHistRef.current, seed + 7) },
        })
      })
    },
    [],
  )

  const applySession = useCallback(
    (s: BackslotSession, { replaceReels = true }: { replaceReels?: boolean } = {}) => {
      finishedSessionRef.current = null
      setSessionId(s.session_id)
      setQueueId(s.queue_id)
      setSpinSeed(s.spin_seed)
      if (replaceReels && s.reels) setReels(s.reels)
      setNextTopUp(Number(s.next_top_up) || 0)
      setCanTopUp(Boolean(s.can_top_up))
      const periodStartIso = s.period_start?.slice(0, 10)
      const periodEndIso = s.period_end?.slice(0, 10)
      if (periodStartIso) {
        setActiveFrom(periodStartIso)
        setLiveSimTime(Date.parse(`${periodStartIso}T00:00:00Z`))
      }
      if (periodEndIso) setActiveTo(periodEndIso)
      const startBase = Number(s.base_balance_start)
      const startQuote = Number(s.quote_balance_start)
      const snapBase = Number.isFinite(startBase) ? startBase : baseAmt
      const snapQuote = Number.isFinite(startQuote) ? startQuote : quoteAmt
      setLiveBaseAmt(snapBase)
      setLiveQuoteAmt(snapQuote)
      const snapQuoteAsset = s.quote_asset ? normalizeAssetSym(s.quote_asset) : ''
      if (snapQuoteAsset) setLiveQuoteAsset(snapQuoteAsset)
      else setLiveQuoteAsset(quoteAsset)
      setLiveBaseAsset(baseAsset)
      if (!liveStreamActiveRef.current) {
        setLiveBase(snapBase)
        setLiveQuote(snapQuote)
      }
      setRunning(true)
      setControlsTab('live')
    },
    [baseAmt, quoteAmt, baseAsset, quoteAsset],
  )

  // Queue status + Live attach via `/queue/stream` SSE (no status polling).
  useEffect(() => {
    const ac = new AbortController()
    let buffer = ''
    let attachInFlight: string | null = null

    const attachProcessing = async (processingId: string) => {
      if (!processingId || processingId === queueIdRef.current) return
      if (attachInFlight === processingId) return
      attachInFlight = processingId
      try {
        const fromPendingIdx = pendingSessionsRef.current.findIndex(
          (s) => s.queue_id === processingId,
        )
        let session: BackslotSession | null = null
        if (fromPendingIdx >= 0) {
          session = pendingSessionsRef.current.splice(fromPendingIdx, 1)[0] ?? null
        }
        if (!session) session = await fetchBackslotByQueue(processingId)
        if (ac.signal.aborted || !session) return
        resetProSeries()
        applySession(session, { replaceReels: true })
        notifyQueueChanged()
      } finally {
        if (attachInFlight === processingId) attachInFlight = null
      }
    }

    const finishCurrent = (status: 'done' | 'failed', finishedQueueId: string) => {
      if (finishedQueueId !== queueIdRef.current) return
      const sid = sessionIdRef.current
      if (!sid || finishedSessionRef.current === sid) return
      finishedSessionRef.current = sid
      liveStreamActiveRef.current = false
      window.dispatchEvent(
        new CustomEvent('backslot-queue-finished', {
          detail: { sessionId: sid, queueId: finishedQueueId, status },
        }),
      )
      const nextPending = pendingSessionsRef.current[0]
      if (nextPending) {
        // Wait for the next `processing` SSE event to attach.
        toast[status === 'done' ? 'success' : 'error'](
          status === 'done'
            ? `Finished · waiting for queue ${nextPending.queue_id.slice(0, 8)}…`
            : `Failed · waiting for queue ${nextPending.queue_id.slice(0, 8)}…`,
        )
        return
      }
      setRunning(false)
      setSpinning(false)
      setPayPhase('idle')
      setSessionId(null)
      setCanTopUp(false)
      setNextTopUp(0)
      toast[status === 'done' ? 'success' : 'error'](
        status === 'done'
          ? 'Backtest finished · adjust dates/stake and Pay to enqueue another'
          : 'Backtest failed · adjust and Pay again',
      )
    }

    const onQueueEvent = (parsed: unknown) => {
      if (!parsed || typeof parsed !== 'object') return
      const o = parsed as Record<string, unknown>
      const event = typeof o.event === 'string' ? o.event : ''
      if (event === 'snapshot') {
        const processingId = typeof o.processing_id === 'string' ? o.processing_id : ''
        if (processingId) void attachProcessing(processingId)
        notifyQueueChanged()
        return
      }
      const id = typeof o.id === 'string' ? o.id : ''
      const status = typeof o.status === 'string' ? o.status : ''
      if (!id || !status) return
      notifyQueueChanged()
      if (status === 'processing' || event === 'processing') {
        void attachProcessing(id)
        return
      }
      if (
        (status === 'done' || status === 'failed') &&
        id === queueIdRef.current &&
        runningRef.current
      ) {
        finishCurrent(status, id)
      }
    }

    const run = async () => {
      while (!ac.signal.aborted) {
        try {
          const response = await fetch(`${apiOrigin}/queue/stream`, {
            signal: ac.signal,
            headers: { Accept: 'text/event-stream' },
          })
          if (!response.ok || !response.body) {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          buffer = ''
          while (!ac.signal.aborted) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            buffer = consumeCompleteSseEvents(buffer, (raw) => {
              try {
                onQueueEvent(JSON.parse(raw) as unknown)
              } catch {
                /* ignore malformed */
              }
            })
          }
        } catch (err) {
          if ((err as DOMException)?.name === 'AbortError') return
        }
        if (ac.signal.aborted) return
        await new Promise((r) => setTimeout(r, 1000))
      }
    }

    void run()
    return () => ac.abort()
  }, [apiOrigin, applySession, fetchBackslotByQueue, notifyQueueChanged, resetProSeries])

  // Live grind stream — same path as Backtest / offchain frontend.
  useEffect(() => {
    if (!running) {
      liveStreamActiveRef.current = false
      return
    }
    const ac = new AbortController()
    let buffer = ''
    liveStreamActiveRef.current = true

    const applyLogPayload = (parsed: unknown) => {
      if (!parsed || typeof parsed !== 'object') return
      const o = parsed as Record<string, unknown>
      const status = typeof o.status === 'string' ? o.status : ''
      if (status === 'INITIALIZED' || status === 'NOT_INITIALIZED') return
      if (Object.keys(o).length === 0) return
      const base = numField(o, 'balance_base')
      const quote = numField(o, 'balance_quote')
      const spot = numField(o, 'spot_price')
      const pnlQuote = numField(o, 'pnl_quote')
      const pnlBase = numField(o, 'pnl_base')
      if (base == null && quote == null && spot == null && pnlQuote == null && pnlBase == null) return
      pushLivePoint(base, quote, spot, pnlQuote, pnlBase, parseLogTime(o))
    }

    const run = async () => {
      while (!ac.signal.aborted) {
        try {
          const latest = await fetch(`${apiOrigin}/logs`, {
            signal: ac.signal,
            headers: { Accept: 'application/json' },
          })
          if (latest.ok) {
            try {
              const snap = await latest.json()
              const logs = snap && typeof snap === 'object' ? (snap as { logs?: unknown }).logs : null
              if (Array.isArray(logs) && logs.length) {
                applyLogPayload(logs[logs.length - 1])
              } else {
                applyLogPayload(snap)
              }
            } catch {
              /* ignore */
            }
          }

          const response = await fetch(`${apiOrigin}/logs/stream?interval=1`, {
            signal: ac.signal,
            headers: { Accept: 'text/event-stream' },
          })
          if (!response.ok || !response.body) {
            await new Promise((r) => setTimeout(r, 800))
            continue
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          buffer = ''
          while (!ac.signal.aborted) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            buffer = consumeCompleteSseEvents(buffer, (raw) => {
              try {
                applyLogPayload(JSON.parse(raw) as unknown)
              } catch {
                /* ignore malformed */
              }
            })
          }
        } catch (err) {
          if ((err as DOMException)?.name === 'AbortError') return
        }
        if (ac.signal.aborted) return
        await new Promise((r) => setTimeout(r, 800))
      }
    }

    void run()
    return () => {
      liveStreamActiveRef.current = false
      ac.abort()
    }
  }, [apiOrigin, running, pushLivePoint])

  const startOrTopUp = useCallback(async () => {
    if (payPhase !== 'idle') return
    setPayMenuOpen(false)
    setPayError('')
    setUsdcShortfall(null)
    setShowX402NetworkSwitch(false)

    const toppingUp =
      runningRef.current &&
      controlsTab === 'live' &&
      canTopUp &&
      nextTopUp > 0 &&
      Boolean(sessionId)
    if (!toppingUp && quoteAmt <= 0 && baseAmt <= 0) {
      setPayError('Set base or quote stake first')
      toast.error('Set base or quote stake first')
      return
    }
    if (payMethod === 'promocode' && !promocodeAllowed) {
      setPayError(
        toppingUp
          ? 'Promocode only covers 1 USDC top-up'
          : 'Promocode only covers 1 USDC (1-day period)',
      )
      toast.error(
        toppingUp
          ? 'Promocode only covers 1 USDC top-up'
          : 'Promocode only covers 1 USDC (1-day period)',
      )
      return
    }
    if (payMethod === 'promocode' && !promocode.trim()) {
      setPayError('Enter a promocode')
      toast.error('Enter a promocode')
      return
    }
    if (payMethod === 'x402' && !hasEvmSigner && !hasSvmSigner) {
      setPayError('Connect an EVM or Solana wallet to pay with x402.')
      return
    }
    if (payMethod === 'x402' && !x402PaymentReady) {
      setPayError('Waiting for wallet signer. Try again in a moment.')
      return
    }
    if (payMethod === 'x402' && !paidFetch) {
      setPayError('Unable to initialize x402 payment client.')
      return
    }

    const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))
    const requestWithPayment = payMethod === 'x402' ? paidFetch! : fetch
    const ownerAddress =
      solanaWallet.address ||
      walletClient?.account?.address ||
      evmAccountAddress ||
      evmWallet.address ||
      '0x00000000000000000000000000000000000000b5'

    const keepWatching = runningRef.current
    setSpinning(!keepWatching && !toppingUp)
    setPayPhase('spinning')
    try {
      if (payMethod === 'x402') {
        const need = chargeUsdc
        const evmOwner =
          walletClient?.account?.address || evmAccountAddress || evmWallet.address || undefined
        let have = 0
        try {
          have = await fetchX402UsdcBalance({
            walletNetwork,
            chainId,
            evmAddress: evmOwner,
            solanaAddress: solanaWallet.address || undefined,
            solanaConnection: solanaWallet.connection,
          })
        } catch (balanceErr) {
          console.warn('[backslot] USDC balance check failed', balanceErr)
          setPayError('Could not read USDC balance on the connected network. Try again.')
          setSpinning(false)
          setPayPhase('idle')
          return
        }
        if (have + 1e-9 < need) {
          setUsdcShortfall({ have: formatUsdcDisplay(have), need: formatUsdcDisplay(need) })
          setSpinning(false)
          setPayPhase('idle')
          return
        }
      }

      const bidUsdc = toppingUp ? topUpBidUsdc : playBidUsdc
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Payment-Method': payMethod,
        'X-Bid-Amount': String(bidUsdc),
      }
      if (payMethod === 'promocode') {
        headers['X-Promocode'] = promocode.trim()
      }

      await sleep(toppingUp || keepWatching ? 200 : 900)
      setPayPhase('setting_up')
      if (!keepWatching && !toppingUp) setSpinning(false)

      const res = toppingUp
        ? await requestWithPayment(`${apiOrigin}/backslot/${sessionId}/topup`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              amount_usdc: String(nextTopUp),
              creator_address: ownerAddress,
              payment_method: payMethod,
            }),
          })
        : await requestWithPayment(`${apiOrigin}/backslot/play`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              base_asset: baseAsset,
              quote_asset: quoteAsset,
              period_start: `${from}T00:00:00Z`,
              period_end: `${to}T23:59:59.999Z`,
              base_balance_start: String(baseAmt),
              quote_balance_start: String(quoteAmt),
              priority_usdc: String(playBidUsdc),
              creator_address: ownerAddress,
              payment_method: payMethod,
              wallet_network: walletNetwork,
            }),
          })
      const raw = await res.text()
      let data: unknown = null
      if (raw) {
        try {
          data = JSON.parse(raw)
        } catch {
          data = raw
        }
      }
      if (!res.ok) {
        throw new Error(formatApiError(data, res.status))
      }
      const session = data as BackslotSession
      if (toppingUp) {
        applySession(session, { replaceReels: true })
        notifyQueueChanged()
        toast.success(
          `Top-up · ${fmt(nextTopUp, 2)} ${liveTopUpAsset} · ${PAY_METHOD_LABEL[payMethod]}`,
        )
      } else if (keepWatching) {
        pendingSessionsRef.current.push(session)
        notifyQueueChanged()
        toast.success(
          `Queued · ${session.queue_id.slice(0, 8)}… · ${formatUsdcDisplay(playBidUsdc)} USDC · ${PAY_METHOD_LABEL[payMethod]}`,
        )
      } else {
        // If another job is already grinding, watch that and park this play in pending.
        const items = await fetchQueueItems()
        const processing = items.find((item) => item.status === 'processing')
        if (processing && processing.id !== session.queue_id) {
          pendingSessionsRef.current.push(session)
          const liveSession = await fetchBackslotByQueue(processing.id)
          resetProSeries()
          if (liveSession) applySession(liveSession, { replaceReels: true })
          else applySession(session, { replaceReels: true })
          notifyQueueChanged()
          toast.success(
            `Queued · ${session.queue_id.slice(0, 8)}… · watching ${processing.id.slice(0, 8)}…`,
          )
        } else {
          resetProSeries()
          setLiveSimTime(Date.parse(`${from}T00:00:00Z`))
          applySession(session, { replaceReels: true })
          notifyQueueChanged()
          toast.success(
            `Backslot live · queue ${session.queue_id.slice(0, 8)}… · ${PAY_METHOD_LABEL[payMethod]}`,
          )
        }
      }
      setSpinning(false)
      setPayPhase('idle')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backslot request failed'
      const lower = msg.toLowerCase()
      const isUserRejected =
        lower.includes('rejected') || lower.includes('denied') || lower.includes('cancel')
      if (payMethod === 'x402' && isUserRejected) {
        setPayError('Payment signature rejected in wallet.')
      } else {
        setPayError(msg)
        toast.error(msg)
      }
      setSpinning(false)
      setPayPhase('idle')
    }
  }, [
    payPhase,
    payMethod,
    promocode,
    promocodeAllowed,
    quoteAmt,
    baseAmt,
    baseAsset,
    quoteAsset,
    from,
    to,
    apiOrigin,
    applySession,
    hasEvmSigner,
    hasSvmSigner,
    x402PaymentReady,
    paidFetch,
    chargeUsdc,
    playBidUsdc,
    topUpBidUsdc,
    nextTopUp,
    canTopUp,
    controlsTab,
    sessionId,
    liveTopUpAsset,
    fetchQueueItems,
    fetchBackslotByQueue,
    notifyQueueChanged,
    resetProSeries,
    walletNetwork,
    chainId,
    solanaWallet.address,
    solanaWallet.connection,
    walletClient,
    evmAccountAddress,
    evmWallet.address,
  ])

  useLayoutEffect(() => {
    const swap = bellySwapRef.current
    const body = prismFrontBodyRef.current
    if (!swap || !body) return

    const syncPrismHeight = () => {
      const h = Math.ceil(body.scrollHeight)
      if (h > 0) swap.style.setProperty('--prism-h', `${h}px`)
    }

    syncPrismHeight()
    const ro = new ResizeObserver(syncPrismHeight)
    ro.observe(body)
    window.addEventListener('resize', syncPrismHeight)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', syncPrismHeight)
    }
  }, [arcadeBellyFlipped])

  return (
    <div className="backslot-page is-arcade">
      <header className="backslot-heading">
        <h1 className="backslot-title">Backtest</h1>
        <p className="backslot-sub">Fact Sheet for Grinder Strategy Verification</p>
      </header>

      <div className="backslot-mode-stage">
      <div
        className="backslot-machine"
        aria-label={isPro ? 'Backtest workspace' : 'Backslot machine'}
      >
        <div className="backslot-machine-chrome" aria-hidden />
        <div className="backslot-xform-flash" aria-hidden />
        <div className="backslot-xform-sparks" aria-hidden />
        <div className={`backslot-reels${isPro ? ' is-pro-charts' : ''}`}>
          <div className="backslot-reel is-inventory">
            <div className="backslot-reel-tag">Inventory</div>
            <div className="backslot-reel-swap">
              <div className={`backslot-reel-swap-pane${isPro ? ' is-active' : ''}`} aria-hidden={!isPro}>
                <ProChart
                  kind="inventory"
                  seed={spinSeed}
                  leftSeries={proInvQuoteSeries}
                  rightSeries={proInvBaseSeries}
                  leftStroke="#38bdf8"
                  rightStroke="#a5b4fc"
                  valueLines={inventoryLines}
                />
              </div>
              <div className={`backslot-reel-swap-pane${!isPro ? ' is-active' : ''}`} aria-hidden={isPro}>
                <ReelChart
                  kind="inventory"
                  seed={spinSeed}
                  spinning={spinning}
                  frames={reels.inventory?.frames}
                  leftSeries={proInvQuoteSeries}
                  rightSeries={proInvBaseSeries}
                  leftStroke="#38bdf8"
                  rightStroke="#a5b4fc"
                  valueLines={[
                    { text: fmtCompact(displayQuote, 2), unit: quoteAsset },
                    { text: fmtCompact(displayBase, 4), unit: baseAsset },
                  ]}
                />
              </div>
            </div>
          </div>
          <div className="backslot-reel is-spot" aria-hidden={isPro}>
            <div className="backslot-reel-tag">Spot price</div>
            <ReelChart
              kind="spot"
              seed={spinSeed + 7}
              spinning={spinning}
              frames={reels.spot?.frames}
              leftSeries={proSpotSeries}
              leftStroke="#ff69b4"
              valuePrimary={running ? `${spotPrimary} ${baseAsset}/${quoteAsset}` : undefined}
            />
          </div>
          <div className="backslot-reel is-yield">
            <div className="backslot-reel-tag">Yield</div>
            <div className="backslot-reel-swap">
              <div className={`backslot-reel-swap-pane${isPro ? ' is-active' : ''}`} aria-hidden={!isPro}>
                <ProChart
                  kind="yield"
                  seed={spinSeed + 3}
                  leftSeries={proYieldQuoteSeries}
                  rightSeries={proYieldBaseSeries}
                  leftStroke="#4ade80"
                  rightStroke="#fbbf24"
                  valueLines={yieldLines}
                />
              </div>
              <div className={`backslot-reel-swap-pane${!isPro ? ' is-active' : ''}`} aria-hidden={isPro}>
                <ReelChart
                  kind="yield"
                  seed={spinSeed + 3}
                  spinning={spinning}
                  frames={reels.yield?.frames}
                  leftSeries={proYieldQuoteSeries}
                  rightSeries={proYieldBaseSeries}
                  leftStroke="#4ade80"
                  rightStroke="#fbbf24"
                  valueLines={yieldLines}
                />
              </div>
            </div>
          </div>

          <div
            className="backslot-timebar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(timeBar.pct)}
            aria-label="Backtest time progress"
          >
            <div className="backslot-timebar-tags">
              <span className="backslot-timebar-end-tag">from</span>
              <span className="backslot-timebar-end-tag">to</span>
            </div>
            <div className="backslot-timebar-track">
              <div className="backslot-timebar-fill" style={{ width: `${timeBar.pct}%` }} />
              <div className="backslot-timebar-thumb" style={{ left: `${timeBar.pct}%` }} />
            </div>
            <div className="backslot-timebar-ends">
              <span>{timeBar.startLabel}</span>
              <span className="backslot-timebar-mid">
                {running ? <span className="backslot-timebar-live">Live</span> : null}
                <span className="backslot-timebar-id" title={queueId || undefined}>
                  {queueId ? queueId.slice(0, 10) : '—'}
                </span>
              </span>
              <span>{timeBar.endLabel}</span>
            </div>
          </div>
        </div>

        <div
          ref={bellySwapRef}
          className={`backslot-belly-swap${isPro ? ' is-pro-flat' : ' is-arcade-hatch'}${
            !isPro && arcadeBellyFlipped ? ' is-open' : ''
          }`}
        >
          <div className="backslot-belly-stage">
            <div className="backslot-trust-prism">
              {/* Top face = motto board (full width) */}
              {!isPro ? (
                <div className="backslot-trust-prism-face is-top" aria-hidden={arcadeBellyFlipped}>
                  <button
                    type="button"
                    className="backslot-trust-board-plate"
                    onClick={() => setArcadeBellyFlipped(true)}
                    disabled={arcadeBellyFlipped}
                    aria-label="Rotate board to edit parameters"
                  >
                    <span className="backslot-trust-board-bolt is-tl" aria-hidden />
                    <span className="backslot-trust-board-bolt is-tr" aria-hidden />
                    <span className="backslot-trust-board-bolt is-bl" aria-hidden />
                    <span className="backslot-trust-board-bolt is-br" aria-hidden />
                    <p className="backslot-trust-board-motto">
                      <svg
                        className="backslot-trust-board-die"
                        viewBox="0 0 32 32"
                        width="22"
                        height="22"
                        aria-hidden="true"
                      >
                        <path className="die-face-top" d="M16 3.2 L27.2 9.2 L16 15.2 L4.8 9.2 Z" />
                        <path className="die-face-left" d="M4.8 9.2 L16 15.2 L16 27.8 L4.8 21.8 Z" />
                        <path className="die-face-right" d="M16 15.2 L27.2 9.2 L27.2 21.8 L16 27.8 Z" />
                        <circle className="die-pip" cx="16" cy="9.2" r="1.15" />
                        <circle className="die-pip" cx="9.6" cy="14.8" r="1.05" />
                        <circle className="die-pip" cx="12.4" cy="18.6" r="1.05" />
                        <circle className="die-pip" cx="15.2" cy="22.4" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="20.8" cy="14.8" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="23.6" cy="18.6" r="1.05" />
                      </svg>
                      <span>RANDOM FILL</span>
                      <svg
                        className="backslot-trust-board-die"
                        viewBox="0 0 32 32"
                        width="22"
                        height="22"
                        aria-hidden="true"
                      >
                        <path className="die-face-top" d="M16 3.2 L27.2 9.2 L16 15.2 L4.8 9.2 Z" />
                        <path className="die-face-left" d="M4.8 9.2 L16 15.2 L16 27.8 L4.8 21.8 Z" />
                        <path className="die-face-right" d="M16 15.2 L27.2 9.2 L27.2 21.8 L16 27.8 Z" />
                        <circle className="die-pip" cx="16" cy="9.2" r="1.15" />
                        <circle className="die-pip" cx="9.6" cy="14.8" r="1.05" />
                        <circle className="die-pip" cx="12.4" cy="18.6" r="1.05" />
                        <circle className="die-pip" cx="15.2" cy="22.4" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="20.8" cy="14.8" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="23.6" cy="18.6" r="1.05" />
                      </svg>
                    </p>
                    <span className="backslot-trust-board-hint">tap to disable random fill</span>
                  </button>
                </div>
              ) : null}

              {/* Front face = parameter panel */}
              <div
                className="backslot-trust-prism-face is-front backslot-controls is-active"
                aria-hidden={!isPro && !arcadeBellyFlipped}
              >
                <div className="backslot-trust-prism-face-body has-risk" ref={prismFrontBodyRef}>
                  <div className="backslot-controls-col backslot-controls-col--period">
                    <label className="backslot-field">
                      <div className="backslot-field-label-row">
                        <span className="backslot-field-label">From</span>
                      </div>
                      <input
                        className="backslot-field-input backslot-date"
                        type="date"
                        lang="en-CA"
                        value={ctrlFrom}
                        max={ctrlTo}
                        disabled={!controlsEditable || (!isPro && !arcadeBellyFlipped)}
                        onChange={(e) => setFrom(e.target.value)}
                      />
                    </label>
                    <label className="backslot-field">
                      <div className="backslot-field-label-row">
                        <span className="backslot-field-label">To</span>
                      </div>
                      <input
                        className="backslot-field-input backslot-date"
                        type="date"
                        lang="en-CA"
                        value={ctrlTo}
                        min={ctrlFrom}
                        max={yesterday}
                        disabled={!controlsEditable || (!isPro && !arcadeBellyFlipped)}
                        onChange={(e) => setTo(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="backslot-controls-col backslot-controls-col--balances">
                    <StepperField
                      label="Base"
                      value={ctrlBaseAmt}
                      onChange={setBaseAmt}
                      step={0.01}
                      decimals={4}
                      min={0}
                      max={controlsEditable ? 1e6 : ctrlBaseAmt}
                      disabled={!controlsEditable || (!isPro && !arcadeBellyFlipped)}
                      asset={ctrlBaseAsset}
                      assets={baseAssets}
                      assetIcons={assetIcons}
                      onAssetChange={setBaseAsset}
                      variant={mode}
                    />
                    <StepperField
                      label="Quote"
                      value={ctrlQuoteAmt}
                      onChange={setQuoteAmt}
                      step={1}
                      decimals={2}
                      min={0}
                      max={controlsEditable ? 1e9 : ctrlQuoteAmt}
                      disabled={!controlsEditable || (!isPro && !arcadeBellyFlipped)}
                      asset={ctrlQuoteAsset}
                      assets={quoteAssets}
                      assetIcons={assetIcons}
                      onAssetChange={setQuoteAsset}
                      variant={mode}
                    />
                  </div>

                  {!isPro ? (
                    <button
                      type="button"
                      className="backslot-trust-flip-die"
                      onClick={() => setArcadeBellyFlipped(false)}
                      disabled={!arcadeBellyFlipped}
                      aria-label="Show motto board"
                      title="Show motto board"
                    >
                      <svg
                        className="backslot-trust-flip-die-icon"
                        viewBox="0 0 32 32"
                        width="22"
                        height="22"
                        aria-hidden="true"
                      >
                        <path className="die-face-top" d="M16 3.2 L27.2 9.2 L16 15.2 L4.8 9.2 Z" />
                        <path className="die-face-left" d="M4.8 9.2 L16 15.2 L16 27.8 L4.8 21.8 Z" />
                        <path className="die-face-right" d="M16 15.2 L27.2 9.2 L27.2 21.8 L16 27.8 Z" />
                        <circle className="die-pip" cx="16" cy="9.2" r="1.15" />
                        <circle className="die-pip" cx="9.6" cy="14.8" r="1.05" />
                        <circle className="die-pip" cx="12.4" cy="18.6" r="1.05" />
                        <circle className="die-pip" cx="15.2" cy="22.4" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="20.8" cy="14.8" r="1.05" />
                        <circle className="die-pip die-pip-bright" cx="23.6" cy="18.6" r="1.05" />
                      </svg>
                      <span className="backslot-trust-flip-die-label">RAND</span>
                    </button>
                  ) : null}

                  <div className="backslot-controls-col backslot-controls-col--risk">
                    <ArcadeRiskFader
                      value={arcadeRisk}
                      onChange={setArcadeRisk}
                      disabled={
                        !controlsEditable || (!isPro && !arcadeBellyFlipped)
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {sessionChromeMounted ? (
          <div
            className={`backslot-run-meta${sessionChromeOpen ? ' is-open' : ''}`}
            aria-hidden={!sessionChromeOpen}
          >
            <div className="backslot-run-meta-body">
              <div
                className="backslot-controls-tabs"
                role="tablist"
                aria-label="Live run or new enqueue"
              >
                <button
                  type="button"
                  role="tab"
                  className={`backslot-controls-tab${controlsTab === 'live' ? ' is-active' : ''}`}
                  aria-selected={controlsTab === 'live'}
                  tabIndex={sessionChromeOpen ? 0 : -1}
                  disabled={!sessionChromeOpen}
                  onClick={() => setControlsTab('live')}
                >
                  <span className="backslot-controls-tab-live-icon" aria-hidden="true" />
                  Live
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`backslot-controls-tab${controlsTab === 'new' ? ' is-active' : ''}`}
                  aria-selected={controlsTab === 'new'}
                  tabIndex={sessionChromeOpen ? 0 : -1}
                  disabled={!sessionChromeOpen}
                  onClick={() => setControlsTab('new')}
                >
                  New backtest
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <div className={`backslot-pay-block${isPro ? ' is-bare' : ''}`}>
          <div className="backtest-pay-actions-wrap" ref={payMethodWrapRef}>
            <div className="backtest-pay-actions-row">
              <div className="backtest-pay-actions">
                <div className="backtest-pay-method-wrap">
                  <span className="backtest-pay-method-caption backtest-pay-method-caption--with-icon">
                    <span className="backtest-pay-method-caption-icon">{PAY_METHOD_CAPTION_ICON}</span>
                    Payment method
                  </span>
                  <div className="backtest-pay-method-control">
                    <button
                      type="button"
                      className={`backtest-pay-method-btn ${payMenuOpen ? 'is-open' : ''}`}
                      onClick={() => {
                        if (!payBusy) setPayMenuOpen((o) => !o)
                      }}
                      disabled={payBusy}
                      title={`Payment method: ${PAY_METHOD_LABEL[payMethod]}`}
                      aria-label={`Payment method: ${PAY_METHOD_LABEL[payMethod]}. Open options.`}
                      aria-expanded={payMenuOpen}
                      aria-haspopup="listbox"
                    >
                      <span className="backtest-pay-method-label">
                        <span className="backtest-pay-method-option-icon" aria-hidden="true">
                          {PAY_METHOD_ICON[payMethod]}
                        </span>
                        {PAY_METHOD_LABEL[payMethod]}
                      </span>
                      <GraiUiCaret className="backtest-pay-method-caret" />
                    </button>
                    {payMenuOpen ? (
                      <div className="backtest-pay-method-list" role="listbox" aria-label="Payment method">
                        {PAY_METHODS.filter((m) => m !== 'promocode' || promocodeAllowed).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="option"
                            aria-selected={payMethod === m}
                            className={`backtest-pay-method-list-item ${payMethod === m ? 'is-active' : ''}`}
                            onClick={() => {
                              setPayMethod(m)
                              setPayError('')
                              setUsdcShortfall(null)
                              setShowX402NetworkSwitch(false)
                              setPayMenuOpen(false)
                            }}
                          >
                            <span className="backtest-pay-method-option-icon" aria-hidden="true">
                              {PAY_METHOD_ICON[m]}
                            </span>
                            {PAY_METHOD_LABEL[m]}
                            {m === 'promocode' ? (
                              <span className="backtest-pay-method-option-hint">1 day</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                {payMethod === 'promocode' ? (
                  <div className="backtest-promocode-inline-wrap backtest-promocode-inline-wrap--in-actions">
                    <div className="backtest-promocode-inline">
                      <input
                        id="backslot-promocode-inline"
                        type="text"
                        className="backtest-promo-input"
                        value={promocode}
                        onChange={(e) => setPromocode(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void startOrTopUp()
                          }
                        }}
                        placeholder="Enter promocode"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label="Promocode"
                        disabled={payBusy}
                      />
                    </div>
                  </div>
                ) : null}
                <button
                  type="button"
                  className={`backtest-pay-btn${
                    payBusy
                      ? ''
                      : usdcShortfall || payError
                        ? ' is-status is-error'
                        : ''
                  }`}
                  disabled={
                    payBusy ||
                    (payMethod === 'promocode' && !promocodeAllowed) ||
                    (walletPreparing && !x402NeedsNetworkSwitch && !x402NeedsSolanaMainnetSwitch)
                  }
                  onClick={() => {
                    if (needsWalletConnection) {
                      setPayError('')
                      setUsdcShortfall(null)
                      openChainSelector()
                      return
                    }
                    if (x402NeedsSolanaMainnetSwitch) {
                      setPayError('')
                      setUsdcShortfall(null)
                      handleSwitchSolana()
                      return
                    }
                    if (x402NeedsNetworkSwitch) {
                      setPayError('')
                      setUsdcShortfall(null)
                      setShowX402NetworkSwitch(true)
                      return
                    }
                    if (walletPreparing) return
                    void startOrTopUp()
                  }}
                  aria-live="polite"
                >
                  {payBusy ? (
                    payPhase === 'spinning'
                      ? isPro
                        ? 'Starting…'
                        : 'Spinning…'
                      : 'Setting up…'
                  ) : usdcShortfallLabel ? (
                    usdcShortfallLabel
                  ) : payError ? (
                    <span className="backtest-pay-btn-status">{payError}</span>
                  ) : (
                    payButtonLabel
                  )}
                </button>
                {payNetworkHint}
                <p className="backtest-time-estimate-note">
                  <span className="backtest-time-estimate-note-line">
                    After payment queues backtest’s to order.
                  </span>
                  <span className="backtest-time-estimate-note-line">
                    {isPro
                      ? 'Results appear on the charts when finished (~5\u00a0min once started).'
                      : 'Results appear on the reels when finished (~5\u00a0min once started).'}
                  </span>
                </p>
              </div>
            </div>
          </div>
          {showNetworkSwitchUi ? (
            <div className="backtest-network-switch" aria-live="polite">
              <span className="backtest-network-switch-label">Switch network to:</span>
              <div
                className="backtest-network-switch-options"
                role="listbox"
                aria-label="Available payment networks"
              >
                {X402_EVM_SWITCH_OPTIONS.map((option) => (
                  <button
                    key={option.chainId}
                    type="button"
                    role="option"
                    className="backtest-network-switch-btn"
                    onClick={() => handleSwitchEvmNetwork(option)}
                  >
                    <span className="backtest-network-switch-btn-icon" aria-hidden="true">
                      <EvmChainListIcon name={option.name} />
                    </span>
                    {option.name}
                  </button>
                ))}
                {!hasEvmSigner ? (
                  <button
                    type="button"
                    role="option"
                    className="backtest-network-switch-btn"
                    onClick={handleSwitchSolana}
                  >
                    <span className="backtest-network-switch-btn-icon" aria-hidden="true">
                      <SolanaClusterIcon clusterId="mainnet-beta" size={14} />
                    </span>
                    Solana
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      </div>
    </div>
  )
}
