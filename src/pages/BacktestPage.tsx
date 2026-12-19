import './BacktestPage.css'
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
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
import { useSolanaWallet } from '../wallets/useSolanaWallet'
import { useEvmWallet } from '../wallets/useEvmWallet'
import { useActiveWallet } from '../wallets/useActiveWallet'
import { useEvmWalletClient } from '../wallets/EvmWalletClientContext'
import { stripTrailingSlash } from '../utils/urlUtils'
import { useWalletContext, type EvmChain } from '../wallets/AppWalletProvider'
import { SolanaClusterIcon } from '../components/SolanaClusterIcon'
import { EvmChainListIcon } from '../components/WalletNetworkSelect'
import { evmHttpTransport } from '../wallets/evmTransports'
import { getAssociatedTokenAddress } from '../grai/pdas'
import { SOLANA_USDC_MAINNET } from '../grs/solana/quoteAssets'
import { consumeCompleteSseEvents } from '../utils/sseParser'
import {
  BACKTEST_SECTION_IDS,
  readBacktestSectionFromHash,
} from '../utils/backtestNavigation'
import { SOLANA_MAINNET_GENESIS } from '../wallets/caip2Network'
import { BacktestHowItWorksModal } from '../components/BacktestHowItWorksModal'

/** Shared backtest API origin (Create + page). */
const BACKTEST_API_URL_PROD = 'https://backtest.grindurus.xyz'
const BACKTEST_API_URL_DEV = 'http://localhost:8001'
const BACKTEST_API_ORIGIN = stripTrailingSlash(
  import.meta.env.DEV ? BACKTEST_API_URL_DEV : BACKTEST_API_URL_PROD,
)

/** Loopback only — free (dev) pay method stays off on any real domain. */
function isBrowserLocalHost(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  )
}

type BacktestQueueStreamListener = (payload: unknown) => void

/**
 * One `/queue/stream` per page — Create (attach/finish) and the queue panel
 * both subscribe here instead of opening parallel SSE connections.
 */
function createBacktestQueueStreamHub(origin: string) {
  const listeners = new Set<BacktestQueueStreamListener>()
  let ac: AbortController | null = null
  let stopTimer: number | null = null
  let runId = 0

  const stop = () => {
    ac?.abort()
    ac = null
  }

  const start = () => {
    if (ac) return
    const myAc = new AbortController()
    ac = myAc
    const gen = ++runId
    void (async () => {
      let buffer = ''
      while (!myAc.signal.aborted && gen === runId) {
        try {
          const response = await fetch(`${origin}/queue/stream`, {
            signal: myAc.signal,
            headers: { Accept: 'text/event-stream' },
          })
          if (!response.ok || !response.body) {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          buffer = ''
          while (!myAc.signal.aborted && gen === runId) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            buffer = consumeCompleteSseEvents(buffer, (raw) => {
              let parsed: unknown
              try {
                parsed = JSON.parse(raw) as unknown
              } catch {
                return
              }
              for (const listener of [...listeners]) {
                try {
                  listener(parsed)
                } catch {
                  /* listener errors must not kill the hub */
                }
              }
            })
          }
        } catch (err) {
          if ((err as DOMException)?.name === 'AbortError') return
        }
        if (myAc.signal.aborted || gen !== runId) return
        await new Promise((r) => setTimeout(r, 1000))
      }
    })()
  }

  return {
    subscribe(listener: BacktestQueueStreamListener) {
      if (stopTimer != null) {
        window.clearTimeout(stopTimer)
        stopTimer = null
      }
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        // Grace so React StrictMode remount keeps the same socket.
        stopTimer = window.setTimeout(() => {
          stopTimer = null
          if (listeners.size === 0) stop()
        }, 150)
      }
    },
  }
}

const backtestQueueStream = createBacktestQueueStreamHub(BACKTEST_API_ORIGIN)

const BacktestCreate = (() => {
  type BacktestCreateMode = 'arcade' | 'pro'

  /** Same payment methods as Backtest; free only on localhost for arcade smoke tests. */
  const ALLOW_FREE_PAY = isBrowserLocalHost()
  const PAY_METHODS = ALLOW_FREE_PAY
    ? (['x402', 'promocode', 'free'] as const)
    : (['x402', 'promocode'] as const)
  type PayMethod = (typeof PAY_METHODS)[number]
  const PAY_METHOD_LABEL: Record<PayMethod, string> = {
    x402: 'x402',
    promocode: 'promocode',
    ...(ALLOW_FREE_PAY ? { free: 'free (dev)' } : {}),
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

  function BacktestCreateUsdcIcon({ size = 14 }: { size?: number }) {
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
    ...(ALLOW_FREE_PAY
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
  type BacktestCreateReels = Partial<Record<ReelKind, ReelBundle>>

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
      return <span className="backtest-create-asset-icon backtest-create-asset-icon--empty" aria-hidden="true" />
    }
    return (
      <img
        className="backtest-create-asset-icon"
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

  type BacktestCreateSession = {
    session_id: string
    queue_id: string
    status: string
    spin_seed: number
    initial_quote_stake: string
    paid_total: string
    reels: BacktestCreateReels
    quote_asset: string
    period_start?: string
    period_end?: string
    base_balance_start?: string
    quote_balance_start?: string
    sessions?: BacktestCreateSession[]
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
    if (isStable) value = 1_000 + Math.random() * (1_000_000 - 1_000)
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
    if (abs >= 10_000) return `${Math.round(n / 1_000)}K`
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

  /** quote + base * spot, aligned on the shared tail. */
  function markQuoteSeries(quote: number[], base: number[], spot: number[]): number[] {
    const n = Math.min(quote.length, base.length, spot.length)
    if (n < 2) return []
    const q = quote.slice(-n)
    const b = base.slice(-n)
    const s = spot.slice(-n)
    return q.map((qi, i) => qi + b[i] * (s[i] > 0 ? s[i] : 0))
  }

  function seriesOrFrame(live: number[], frames: ReelFrame[] | undefined, index: number): number[] {
    if (live.length >= 2) return live
    const fromFrame = frames?.[index]?.series ?? frames?.[0]?.series
    return Array.isArray(fromFrame) ? fromFrame : []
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
      args.rightStroke || (kind === 'inventory' ? '#7dd3fc' : kind === 'yield' ? '#86efac' : '#ff8ac8')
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
    hideRightAxis = false,
  }: {
    plot: ReturnType<typeof buildDualAxisPlot>
    dual: boolean
    dashedRight?: boolean
    className?: string
    compactAxis?: boolean
    hideRightAxis?: boolean
  }) {
    const { chartW, chartH, leftPath, rightPath, leftTicks, rightTicks, leftRange, rightRange } = plot
    const showRightAxis = dual && !hideRightAxis
    return (
      <div
        className={`backtest-create-pro-chart-plot${showRightAxis ? ' is-dual-axis' : ' is-single-axis'}${className ? ` ${className}` : ''}`}
      >
        <div className="backtest-create-pro-chart-y is-left" aria-hidden="true">
          {[...leftTicks].reverse().map((t, i) => (
            <span key={`L-${t}-${i}`} className="backtest-create-pro-chart-y-tick is-quote">
              {fmtAxisTick(t, leftTicks, compactAxis)}
            </span>
          ))}
        </div>
        <div className="backtest-create-pro-chart-canvas">
          <svg
            className="backtest-create-pro-chart-svg"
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
                  className="backtest-create-pro-chart-grid"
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
        {showRightAxis ? (
          <div className="backtest-create-pro-chart-y is-right" aria-hidden="true">
            {[...rightTicks].reverse().map((t, i) => (
              <span key={`R-${t}-${i}`} className="backtest-create-pro-chart-y-tick is-base">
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
    valueHeader,
    valueLines,
    leftSeries,
    rightSeries,
    markSeries,
    splitSeries = false,
    splitActive = false,
    onSplitHover,
    onSplitToggle,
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
    /** Shown above the chart (spot_price). */
    valueHeader?: { text: string; unit?: string; label?: string } | null
    /** Equal-weight overlay lines (inventory base/quote, yield pnl_quote/pnl_base). */
    valueLines?: { text: string; unit?: string; label?: string }[]
    leftSeries?: number[]
    rightSeries?: number[]
    /** Default arcade line: quote + base * spot. */
    markSeries?: number[]
    /** Hover / click splits the mark line into quote and base. */
    splitSeries?: boolean
    splitActive?: boolean
    onSplitHover?: (hovered: boolean) => void
    onSplitToggle?: () => void
    leftStroke?: string
    rightStroke?: string
  }) {
    const strips = useMemo(() => {
      const strokeFor = () =>
        leftStroke ||
        (kind === 'inventory' ? '#38bdf8' : kind === 'yield' ? '#4ade80' : '#ff69b4')
      const rightStrokeFor = () =>
        rightStroke || (kind === 'inventory' ? '#7dd3fc' : kind === 'yield' ? '#86efac' : '#ff8ac8')

      const fallbackSeries = (offset: number) =>
        series(seed * 31 + offset + kind.length * 13, 28, kind === 'yield' ? 0.2 : 0.35, 3.4)

      const primary =
        (Array.isArray(markSeries) && markSeries.length >= 2
          ? markSeries
          : Array.isArray(leftSeries) && leftSeries.length >= 2
            ? leftSeries
            : frames && frames.length > 0
              ? frames[0].series
              : fallbackSeries(0)) || fallbackSeries(0)

      if (splitActive) {
        const left =
          Array.isArray(leftSeries) && leftSeries.length >= 2
            ? leftSeries
            : frames && frames.length > 0
              ? frames[0].series
              : fallbackSeries(0)
        const right =
          Array.isArray(rightSeries) && rightSeries.length >= 2
            ? rightSeries
            : frames && frames.length > 1
              ? frames[1].series
              : fallbackSeries(97)
        return [
          { stroke: strokeFor(), d: pathFromSeries(left, 120, 72), dashed: false },
          {
            stroke: rightStrokeFor(),
            d: pathFromSeries(right, 120, 72),
            dashed: kind === 'yield',
          },
        ]
      }

      return [{ stroke: strokeFor(), d: pathFromSeries(primary, 120, 72), dashed: false }]
    }, [
      kind,
      seed,
      frames,
      leftSeries,
      rightSeries,
      markSeries,
      leftStroke,
      rightStroke,
      splitActive,
    ])

    const splitPlot = useMemo(() => {
      if (!splitActive) return null
      const fallbackSeries = (offset: number) =>
        series(seed * 31 + offset + kind.length * 13, 28, kind === 'yield' ? 0.2 : 0.35, 3.4)
      const left =
        Array.isArray(leftSeries) && leftSeries.length >= 2
          ? leftSeries
          : frames && frames.length > 0
            ? frames[0].series
            : fallbackSeries(0)
      const right =
        Array.isArray(rightSeries) && rightSeries.length >= 2
          ? rightSeries
          : frames && frames.length > 1
            ? frames[1].series
            : fallbackSeries(97)
      return buildDualAxisPlot({
        kind,
        seed,
        leftSeries: left,
        rightSeries: right,
        leftStroke,
        rightStroke,
        dual: true,
        chartW: 120,
        chartH: 72,
        tickCount: 3,
      })
    }, [splitActive, kind, seed, frames, leftSeries, rightSeries, leftStroke, rightStroke])

    const settledOverlay = !spinning && strips.length > 0
    const compactSpot = kind === 'spot'
    const hasValueHeader = Boolean(valueHeader)

    return (
      <div
        className={`backtest-create-reel-body${compactSpot ? ' is-spot-compact' : ''}${
          hasValueHeader ? ' has-value-header' : ''
        }${splitActive ? ' is-split-values' : ''}`}
      >
        <div
          className={`backtest-create-reel-window${spinning ? ' is-spinning' : ''}${
            splitSeries ? ' is-split-interactive' : ''
          }${splitActive ? ' is-split-series' : ''}${
            splitActive && settledOverlay ? ' is-axis-plot' : ''
          }`}
          role={splitSeries ? 'button' : undefined}
          tabIndex={splitSeries ? 0 : undefined}
          aria-pressed={splitSeries ? splitActive : undefined}
          aria-label={
            splitSeries
              ? splitActive
                ? kind === 'yield'
                  ? 'Show mark PnL'
                  : 'Show mark inventory'
                : kind === 'yield'
                  ? 'Show quote and base PnL'
                  : 'Show quote and base inventory'
              : undefined
          }
          onPointerEnter={splitSeries ? () => onSplitHover?.(true) : undefined}
          onPointerLeave={splitSeries ? () => onSplitHover?.(false) : undefined}
          onClick={splitSeries ? () => onSplitToggle?.() : undefined}
          onKeyDown={
            splitSeries
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSplitToggle?.()
                  }
                }
              : undefined
          }
        >
          {valueHeader ? (
            <div
              className={`backtest-create-reel-value backtest-create-reel-value--${kind} is-header`}
              aria-live="polite"
            >
              <span className="backtest-create-reel-value-line">
                {valueHeader.label ? (
                  <span className="backtest-create-reel-value-label">{valueHeader.label}:</span>
                ) : null}
                {valueHeader.text}
                {valueHeader.unit ? (
                  <span className="backtest-create-reel-value-unit">{valueHeader.unit}</span>
                ) : null}
              </span>
            </div>
          ) : null}
          {settledOverlay && splitActive && splitPlot ? (
            <DualAxisPlotView
              plot={splitPlot}
              dual
              hideRightAxis
              dashedRight={kind === 'yield'}
              className="is-arcade-embed"
              compactAxis
            />
          ) : settledOverlay ? (
            <svg
              className="backtest-create-reel-frame"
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
                  strokeDasharray={s.dashed ? '5 3' : undefined}
                />
              ))}
            </svg>
          ) : (
            <div
              className="backtest-create-reel-strip"
              style={{ animationDuration: spinning ? `${1.1 + (seed % 3) * 0.25}s` : undefined }}
            >
              {strips.map((s, i) => (
                <svg key={i} className="backtest-create-reel-frame" viewBox="0 0 120 72" preserveAspectRatio="none" aria-hidden>
                  <path
                    d={s.d}
                    fill="none"
                    stroke={s.stroke}
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeDasharray={s.dashed ? '5 3' : undefined}
                  />
                </svg>
              ))}
              <svg className="backtest-create-reel-frame" viewBox="0 0 120 72" preserveAspectRatio="none" aria-hidden>
                <path d={strips[0]?.d ?? ''} fill="none" stroke={strips[0]?.stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
              </svg>
            </div>
          )}
        </div>
        {valueLines && valueLines.length > 0 ? (
          <div
            className={`backtest-create-reel-value backtest-create-reel-value--${kind} is-peer-lines`}
            aria-live="polite"
          >
            <div className="backtest-create-reel-value-stack">
              {valueLines.map((line, i) => (
                <span
                  key={i}
                  className={`backtest-create-reel-value-line${
                    line.label?.startsWith('Mark') ? ' is-usd' : ''
                  }`}
                >
                  {line.text}
                  {line.unit ? <span className="backtest-create-reel-value-unit">{line.unit}</span> : null}
                </span>
              ))}
            </div>
          </div>
        ) : valuePrimary ? (
          <div className={`backtest-create-reel-value backtest-create-reel-value--${kind}`} aria-live="polite">
            <span className="backtest-create-reel-value-main">
              {valuePrimary}
              {valueUnit ? <span className="backtest-create-reel-value-unit">{valueUnit}</span> : null}
            </span>
            {valueSecondary ? <span className="backtest-create-reel-value-sub">{valueSecondary}</span> : null}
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
      <div className={`backtest-create-pro-chart backtest-create-pro-chart--${kind}`}>
        <DualAxisPlotView plot={plot} dual dashedRight={kind === 'yield'} />
        {valueLines && valueLines.length > 0 ? (
          <div className={`backtest-create-pro-metrics backtest-create-pro-metrics--${kind}`} aria-live="polite">
            {valueLines.map((line, i) => (
              <div
                key={i}
                className={`backtest-create-pro-metric ${
                  line.label?.startsWith('Mark')
                    ? 'is-usd'
                    : i === 0
                      ? 'is-quote'
                      : 'is-base'
                }`}
              >
                <span className="backtest-create-pro-metric-label">
                  {line.label || metricLabels[i] || 'Value'}
                </span>
                <span className="backtest-create-pro-metric-value">
                  {line.text}
                  {line.unit ? <span className="backtest-create-pro-metric-unit">{line.unit}</span> : null}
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

  const ARCADE_RISK_LEVELS: readonly {
    id: ArcadeRisk
    label: string
    top: string
    left: string
  }[] = [
    {
      id: 'high',
      label: 'high',
      top: 'calc(0.78rem + 2px)',
      left: 'calc(0.78rem + 2px)',
    },
    { id: 'med', label: 'half', top: '50%', left: '50%' },
    {
      id: 'low',
      label: 'low',
      top: 'calc(100% - 0.78rem - 2px)',
      left: 'calc(100% - 0.78rem - 2px)',
    },
  ]

  function riskFromPointer(
    clientX: number,
    clientY: number,
    track: HTMLElement,
    horizontal: boolean,
  ): ArcadeRisk {
    const rect = track.getBoundingClientRect()
    const t = horizontal
      ? rect.width > 0
        ? (clientX - rect.left) / rect.width
        : 0.5
      : rect.height > 0
        ? (clientY - rect.top) / rect.height
        : 0.5
    if (t < 0.33) return 'high'
    if (t < 0.66) return 'med'
    return 'low'
  }

  function ArcadeScrollFader({
    label,
    value,
    min,
    max,
    step,
    format,
    onChange,
    disabled,
    wellTone,
    tickEveryStep,
  }: {
    label: string
    value: number
    min: number
    max: number
    step: number
    format: (n: number) => string
    onChange: (next: number) => void
    disabled?: boolean
    /** Green→red track for grind-probability mapping (ROI). */
    wellTone?: 'probability'
    /** One tick mark per step (e.g. every second on Loop). */
    tickEveryStep?: boolean
  }) {
    const trackRef = useRef<HTMLDivElement | null>(null)
    const draggingRef = useRef(false)
    const span = Math.max(step, max - min)
    const t = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0
    const stepCount = Math.max(1, Math.round(span / step))
    const tickCount = tickEveryStep ? stepCount + 1 : 11

    const applyFromEvent = useCallback(
      (clientX: number) => {
        const track = trackRef.current
        if (!track) return
        const rect = track.getBoundingClientRect()
        const raw = rect.width > 0 ? (clientX - rect.left) / rect.width : 0
        const clamped = Math.min(1, Math.max(0, raw))
        const stepped = Math.round((min + clamped * span) / step) * step
        onChange(Number(Math.min(max, Math.max(min, stepped)).toFixed(6)))
      },
      [max, min, onChange, span, step],
    )

    useEffect(() => {
      if (disabled) return
      const onMove = (e: PointerEvent) => {
        if (!draggingRef.current) return
        applyFromEvent(e.clientX)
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

    return (
      <div
        className={`backtest-create-scroll-fader${disabled ? ' is-disabled' : ''}`}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) return
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault()
            onChange(Number(Math.min(max, value + step).toFixed(6)))
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault()
            onChange(Number(Math.max(min, value - step).toFixed(6)))
          } else if (e.key === 'Home') {
            e.preventDefault()
            onChange(min)
          } else if (e.key === 'End') {
            e.preventDefault()
            onChange(max)
          }
        }}
      >
        <div className="backtest-create-scroll-fader-head">
          <span className="backtest-create-scroll-fader-title">{label}</span>
          <span className="backtest-create-scroll-fader-value">{format(value)}</span>
        </div>
        <div
          ref={trackRef}
          className={`backtest-create-scroll-fader-well${
            wellTone === 'probability' ? ' is-probability' : ''
          }${tickEveryStep ? ' is-per-step' : ''}`}
          style={
            tickEveryStep
              ? ({ ['--fader-tick-intervals' as string]: stepCount } as CSSProperties)
              : undefined
          }
          onPointerDown={(e) => {
            if (disabled) return
            e.preventDefault()
            draggingRef.current = true
            ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
            applyFromEvent(e.clientX)
          }}
        >
          <span
            className={`backtest-create-scroll-fader-ticks${tickEveryStep ? ' is-per-step' : ''}`}
            aria-hidden
          >
            {tickEveryStep
              ? null
              : Array.from({ length: tickCount }, (_, i) => (
                  <span key={i} className="backtest-create-scroll-fader-tick" />
                ))}
          </span>
          <span className="backtest-create-scroll-fader-slot" aria-hidden />
          <span
            className="backtest-create-scroll-fader-fill"
            style={{ width: `${t * 100}%` }}
            aria-hidden
          />
          <span
            className="backtest-create-scroll-fader-knob"
            style={{ left: `${t * 100}%` }}
            aria-hidden
          >
            <span className="backtest-create-scroll-fader-knob-line" />
          </span>
        </div>
      </div>
    )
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
    const horizontalRef = useRef(false)
    const [horizontal, setHorizontal] = useState(() =>
      typeof window !== 'undefined' ? window.matchMedia('(max-width: 640px)').matches : false,
    )

    useEffect(() => {
      const mq = window.matchMedia('(max-width: 640px)')
      const sync = () => {
        horizontalRef.current = mq.matches
        setHorizontal(mq.matches)
      }
      sync()
      mq.addEventListener('change', sync)
      return () => mq.removeEventListener('change', sync)
    }, [])

    const applyFromEvent = useCallback(
      (clientX: number, clientY: number) => {
        const track = trackRef.current
        if (!track) return
        onChange(riskFromPointer(clientX, clientY, track, horizontalRef.current))
      },
      [onChange],
    )

    useEffect(() => {
      if (disabled) return
      const onMove = (e: PointerEvent) => {
        if (!draggingRef.current) return
        applyFromEvent(e.clientX, e.clientY)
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

    const level = ARCADE_RISK_LEVELS.find((l) => l.id === value)
    const knobStyle = horizontal
      ? { left: level?.left ?? '50%', top: '50%' }
      : { top: level?.top ?? '50%' }

    return (
      <div
        className={`backtest-create-risk-fader${horizontal ? ' is-horizontal' : ''}${
          disabled ? ' is-disabled' : ''
        }`}
        role="slider"
        aria-label="Inventory risk"
        aria-orientation={horizontal ? 'horizontal' : 'vertical'}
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
          const raise = horizontal
            ? e.key === 'ArrowRight' || e.key === 'ArrowUp'
            : e.key === 'ArrowUp' || e.key === 'ArrowRight'
          const lower = horizontal
            ? e.key === 'ArrowLeft' || e.key === 'ArrowDown'
            : e.key === 'ArrowDown' || e.key === 'ArrowLeft'
          if (raise) {
            e.preventDefault()
            onChange(value === 'low' ? 'med' : 'high')
          } else if (lower) {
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
        <div className="backtest-create-risk-fader-title" aria-hidden>
          <span>inventory</span>
          <span>risk</span>
        </div>
        <div className="backtest-create-risk-fader-body">
          <div className="backtest-create-risk-fader-labels" aria-hidden>
            {ARCADE_RISK_LEVELS.map((lvl) => (
              <button
                key={lvl.id}
                type="button"
                className={`backtest-create-risk-fader-label is-${lvl.id}${
                  value === lvl.id ? ' is-active' : ''
                }`}
                style={horizontal ? { left: lvl.left } : { top: lvl.top }}
                disabled={disabled}
                tabIndex={-1}
                onClick={() => onChange(lvl.id)}
              >
                {lvl.label}
              </button>
            ))}
          </div>
          <div
            ref={trackRef}
            className="backtest-create-risk-fader-well"
            onPointerDown={(e) => {
              if (disabled) return
              e.preventDefault()
              draggingRef.current = true
              ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
              applyFromEvent(e.clientX, e.clientY)
            }}
          >
            <span className="backtest-create-risk-fader-ticks" aria-hidden>
              {Array.from({ length: 11 }, (_, i) => (
                <span key={i} className="backtest-create-risk-fader-tick" />
              ))}
            </span>
            <span className="backtest-create-risk-fader-slot" aria-hidden />
            <span className="backtest-create-risk-fader-knob" style={knobStyle} aria-hidden>
              <span className="backtest-create-risk-fader-knob-line" />
            </span>
          </div>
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
    variant?: BacktestCreateMode
  }) {
    const isProField = variant === 'pro'
    const [menuOpen, setMenuOpen] = useState(false)
    const [assetQuery, setAssetQuery] = useState('')
    const [amountFocused, setAmountFocused] = useState(false)
    const [amountDraft, setAmountDraft] = useState(() => fmt(value, decimals))
    const [listStyle, setListStyle] = useState<CSSProperties | null>(null)
    const [assetLabelMarquee, setAssetLabelMarquee] = useState(false)
    const menuRef = useRef<HTMLDivElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const searchRef = useRef<HTMLInputElement>(null)
    const assetLabelRef = useRef<HTMLSpanElement>(null)

    const filteredAssets = useMemo(() => {
      const q = normalizeAssetSym(assetQuery)
      if (!q) return assets
      return assets.filter((a) => a.includes(q))
    }, [assetQuery, assets])

    useEffect(() => {
      if (!amountFocused) setAmountDraft(fmt(value, decimals))
    }, [amountFocused, value, decimals])

    useLayoutEffect(() => {
      const label = assetLabelRef.current
      if (!label) return
      const measure = () => {
        const overflow = Math.max(0, label.scrollWidth - label.clientWidth)
        label.style.setProperty('--marquee-shift', `${overflow}px`)
        setAssetLabelMarquee(overflow > 1)
      }
      measure()
      const ro = new ResizeObserver(measure)
      ro.observe(label)
      return () => ro.disconnect()
    }, [asset, isProField, variant])

    useLayoutEffect(() => {
      if (!menuOpen) {
        setListStyle(null)
        return
      }
      const place = () => {
        const trigger = menuRef.current
        if (!trigger) return
        const rect = trigger.getBoundingClientRect()
        const width = Math.max(200, rect.width)
        const gap = 4
        const maxH = Math.min(352, window.innerHeight * 0.55)
        const spaceAbove = rect.top - gap
        const spaceBelow = window.innerHeight - rect.bottom - gap
        const openUp = spaceAbove >= Math.min(maxH, 180) || spaceAbove > spaceBelow
        const height = Math.min(maxH, openUp ? spaceAbove : spaceBelow)
        let left = rect.right - width
        left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
        const top = openUp ? Math.max(8, rect.top - gap - height) : rect.bottom + gap
        setListStyle({
          position: 'fixed',
          top,
          left,
          width,
          maxHeight: height,
          zIndex: 12000,
        })
      }
      place()
      window.addEventListener('resize', place)
      window.addEventListener('scroll', place, true)
      return () => {
        window.removeEventListener('resize', place)
        window.removeEventListener('scroll', place, true)
      }
    }, [menuOpen])

    useEffect(() => {
      if (!menuOpen) return
      const onDoc = (e: MouseEvent) => {
        const t = e.target as Node
        if (menuRef.current?.contains(t) || listRef.current?.contains(t)) return
        setMenuOpen(false)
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
      <div className={`backtest-create-field${isProField ? ' is-pro-field' : ''}`}>
        <div className="backtest-create-field-label-row">
          <span className="backtest-create-field-label">{label}</span>
        </div>
        <div className={`backtest-create-field-row${isProField ? ' is-pro-row' : ' is-arcade-row'}`}>
          {!isProField ? (
            <button
              type="button"
              className="backtest-create-step-btn backtest-create-step-btn--die"
              disabled={disabled}
              onClick={rollRandom}
              aria-label={`Fill random ${asset} amount`}
              title={`Random ${asset} amount`}
            >
              <svg className="backtest-create-amount-random-die" viewBox="0 0 32 32" aria-hidden="true">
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
          <div className="backtest-create-amount-input-wrap">
            <input
              className="backtest-create-field-input"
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
                className="backtest-create-amount-random-btn is-pro"
                disabled={disabled}
                onClick={rollRandom}
                aria-label={`Sample ${asset} amount`}
                title={`Sample ${asset} amount`}
              >
                <svg
                  className="backtest-create-amount-sample-icon"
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
            className={`backtest-create-asset-select-wrap${menuOpen ? ' is-open' : ''}`}
            ref={menuRef}
          >
            <button
              type="button"
              className="backtest-create-asset-select"
              disabled={disabled}
              aria-label={`${label} asset: ${asset}`}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              onClick={() => {
                if (!disabled) setMenuOpen((o) => !o)
              }}
            >
              <AssetIcon symbol={asset} icons={assetIcons} />
              <span
                ref={assetLabelRef}
                className={`backtest-create-asset-select-label${assetLabelMarquee ? ' is-marquee' : ''}`}
              >
                <span className="backtest-create-asset-select-label-text">{asset}</span>
              </span>
              <GraiUiCaret className="backtest-create-asset-select-caret" />
            </button>
            {menuOpen && listStyle
              ? createPortal(
                  <div
                    ref={listRef}
                    className="backtest-create-asset-list is-portaled"
                    role="listbox"
                    aria-label={`${label} asset`}
                    style={listStyle}
                  >
                    <div className="backtest-create-asset-list-search">
                      <input
                        ref={searchRef}
                        className="backtest-create-asset-list-search-input"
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
                    <div className="backtest-create-asset-list-scroll">
                      {filteredAssets.length === 0 ? (
                        <div className="backtest-create-asset-list-empty">No matches</div>
                      ) : (
                        filteredAssets.map((a) => (
                          <button
                            key={a}
                            type="button"
                            role="option"
                            aria-selected={asset === a}
                            className={`backtest-create-asset-list-item${asset === a ? ' is-active' : ''}`}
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
                  </div>,
                  document.body,
                )
              : null}
          </div>
        </div>
      </div>
    )
  }

  function BacktestCreate() {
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

    const apiOrigin = BACKTEST_API_ORIGIN

    const [isHowItWorksOpen, setIsHowItWorksOpen] = useState(false)
    const [from, setFrom] = useState(defaultFrom)
    const [to, setTo] = useState(yesterday)
    /** Period shown on reels/timebar while a session is live (independent of form edits). */
    const [activeFrom, setActiveFrom] = useState(defaultFrom)
    const [activeTo, setActiveTo] = useState(yesterday)
    const [baseAmt, setBaseAmt] = useState(0)
    const [quoteAmt, setQuoteAmt] = useState(1_000_000)
    const [baseAssets, setBaseAssets] = useState<string[]>([...DEFAULT_BASE_ASSETS])
    const [quoteAssets, setQuoteAssets] = useState<string[]>([...DEFAULT_QUOTE_ASSETS])
    const [assetIcons, setAssetIcons] = useState<Record<string, string>>({})
    const [baseAsset, setBaseAsset] = useState<string>(DEFAULT_BASE_ASSETS[0])
    const [quoteAsset, setQuoteAsset] = useState<string>(DEFAULT_QUOTE_ASSETS[1])
    const mode: BacktestCreateMode = 'arcade'
    const isPro = false
    /** Arcade belly: false = motto board, true = params face (default). */
    const [arcadeBellyFlipped, setArcadeBellyFlipped] = useState(true)
    const [arcadeTuneOpen, setArcadeTuneOpen] = useState(false)
    const [arcadeRisk, setArcadeRisk] = useState<ArcadeRisk>('med')
    /** Arcade TUNE defaults (loop_period in seconds of market time). ν is auto-set in fund(). */
    const ARCADE_TUNE_DEFAULTS = {
      returnPercent: 1.004,
      loopPeriod: 30,
      drawdown: 0.99,
    } as const
    const [arcadeReturnPercent, setArcadeReturnPercent] = useState(ARCADE_TUNE_DEFAULTS.returnPercent)
    const [arcadeLoopPeriod, setArcadeLoopPeriod] = useState(ARCADE_TUNE_DEFAULTS.loopPeriod)
    const [arcadeDrawdown, setArcadeDrawdown] = useState(ARCADE_TUNE_DEFAULTS.drawdown)
    const bellySwapRef = useRef<HTMLDivElement | null>(null)
    const prismFrontBodyRef = useRef<HTMLDivElement | null>(null)

    const rollRandomPeriod = useCallback(() => {
      const earliest = shiftInputDate(yesterday, -365)
      const a = randomInputDate(earliest, yesterday)
      const b = randomInputDate(earliest, yesterday)
      if (a <= b) {
        setFrom(a)
        setTo(b)
      } else {
        setFrom(b)
        setTo(a)
      }
    }, [yesterday])

    const [running, setRunning] = useState(false)
    const [spinning, setSpinning] = useState(false)
    /** Button phases after Pay: spin reels → setup → idle label again. */
    const [payPhase, setPayPhase] = useState<'idle' | 'spinning' | 'setting_up'>('idle')
    const [spinSeed, setSpinSeed] = useState(1)
    const [reels, setReels] = useState<BacktestCreateReels>({})
    const [sessionId, setSessionId] = useState<string | null>(null)
    const [queueId, setQueueId] = useState<string | null>(null)
    const [searchParams] = useSearchParams()
    const promoFromUrl = (searchParams.get('promo') || '').trim()
    const [payMethod, setPayMethod] = useState<PayMethod>(() =>
      (typeof window !== 'undefined' &&
        (new URLSearchParams(window.location.search).get('promo') || '').trim())
        ? 'promocode'
        : 'x402',
    )
    const [payMenuOpen, setPayMenuOpen] = useState(false)
    const [promocode, setPromocode] = useState(() => {
      const fromUrl =
        typeof window !== 'undefined'
          ? (new URLSearchParams(window.location.search).get('promo') || '').trim()
          : ''
      if (fromUrl) return fromUrl
      return import.meta.env.DEV ? 'BACKSLOT' : ''
    })
    const [promoMaxDays, setPromoMaxDays] = useState<number | null>(null)
    const [promoLookupError, setPromoLookupError] = useState('')
    const [showX402NetworkSwitch, setShowX402NetworkSwitch] = useState(false)
    const [payError, setPayError] = useState('')
    const [usdcShortfall, setUsdcShortfall] = useState<{ have: string; need: string } | null>(null)
    const [liveBase, setLiveBase] = useState<number | null>(null)
    const [liveQuote, setLiveQuote] = useState<number | null>(null)
    /** Frozen play stake shown on the Start reel (not live inventory). */
    const [startBaseAmt, setStartBaseAmt] = useState<number | null>(null)
    const [startQuoteAmt, setStartQuoteAmt] = useState<number | null>(null)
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
        return { pct: 0, startLabel: '', nowLabel: '', endLabel: '' }
      }
      const now = liveSimTime != null && Number.isFinite(liveSimTime) ? liveSimTime : start
      const clamped = Math.min(end, Math.max(start, now))
      const pct = ((clamped - start) / (end - start)) * 100
      return {
        pct,
        startLabel: fmtAxisTime(start),
        nowLabel: fmtAxisTime(clamped),
        endLabel: fmtAxisTime(end),
      }
    }, [periodStartMs, periodEndMs, liveSimTime])

    const payBusy = payPhase !== 'idle'
    const controlsLocked = !isPro && !arcadeBellyFlipped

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
    const chargeUsdc = playBidUsdc
    const promocodePeriodOk =
      promoMaxDays != null && Number.isFinite(promoMaxDays) && periodDays <= promoMaxDays
    const promocodeReady =
      payMethod !== 'promocode' || (Boolean(promocode.trim()) && promocodePeriodOk && !promoLookupError)

    const displayBase = liveBase ?? baseAmt
    const displayQuote = liveQuote ?? quoteAmt
    const displayPnlQuote = livePnlQuote ?? 0
    const displayPnlBase = livePnlBase ?? 0
    const displaySpot = liveSpot != null && liveSpot > 0 ? liveSpot : null
    const spotStartBase = startBaseAmt ?? baseAmt
    const spotStartQuote = startQuoteAmt ?? quoteAmt
    const markQuote = (quote: number, base: number) =>
      displaySpot == null ? null : quote + base * displaySpot
    const fmtSigned = (n: number, d: number) => {
      const v = Math.abs(n) < 1e-8 ? 0 : n
      return `${v >= 0 ? '+' : ''}${fmtCompact(v, d)}`
    }
    const fmtMark = (n: number | null, signed = false) => {
      if (n == null) return '—'
      if (signed) {
        const v = Math.abs(n) < 1e-8 ? 0 : n
        return `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`
      }
      return `$${n.toFixed(2)}`
    }
    const inventoryMark = markQuote(displayQuote, displayBase)
    const yieldMark = markQuote(displayPnlQuote, displayPnlBase)
    const spotStartMark = markQuote(spotStartQuote, spotStartBase)
    const inventoryLines = [
      { text: fmtCompact(displayQuote, 2), unit: quoteAsset, label: 'Quote' },
      { text: fmtCompact(displayBase, 4), unit: baseAsset, label: 'Base' },
      { text: fmtMark(inventoryMark), label: 'Mark' },
    ]
    const yieldLines = [
      { text: fmtSigned(displayPnlQuote, 2), unit: quoteAsset, label: 'Quote PnL' },
      { text: fmtSigned(displayPnlBase, 4), unit: baseAsset, label: 'Base PnL' },
      { text: fmtMark(yieldMark, true), label: 'Mark PnL' },
    ]
    const spotPriceHeader = {
      text: displaySpot == null ? '—' : fmtCompact(displaySpot, 2),
      unit: `${quoteAsset}/${baseAsset}`,
    }
    const spotArcadeLines = [
      { text: fmtCompact(spotStartQuote, 2), unit: quoteAsset, label: 'Quote' },
      { text: fmtCompact(spotStartBase, 4), unit: baseAsset, label: 'Base' },
      { text: fmtMark(spotStartMark), label: 'Mark' },
    ]

    useEffect(() => {
      if (!promoFromUrl) return
      setPromocode(promoFromUrl)
      setPayMethod('promocode')
    }, [promoFromUrl])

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
      if (payMethod !== 'promocode') {
        setPromoMaxDays(null)
        setPromoLookupError('')
        return
      }
      const code = promocode.trim()
      if (!code) {
        setPromoMaxDays(null)
        setPromoLookupError('')
        return
      }
      const ac = new AbortController()
      const timer = window.setTimeout(() => {
        void (async () => {
          try {
            const res = await fetch(`${apiOrigin}/promocode/${encodeURIComponent(code)}`, {
              signal: ac.signal,
            })
            if (ac.signal.aborted) return
            if (res.status === 404) {
              setPromoMaxDays(null)
              setPromoLookupError('Invalid promocode')
              return
            }
            if (res.status === 406) {
              setPromoMaxDays(null)
              setPromoLookupError('Promocode exhausted')
              return
            }
            if (!res.ok) {
              setPromoMaxDays(null)
              setPromoLookupError('Promocode lookup failed')
              return
            }
            const payload = (await res.json()) as { max_days?: number }
            const days = Number(payload.max_days)
            if (!Number.isFinite(days) || days < 1) {
              setPromoMaxDays(null)
              setPromoLookupError('Invalid promocode')
              return
            }
            setPromoMaxDays(days)
            setPromoLookupError('')
          } catch (err) {
            if ((err as DOMException)?.name === 'AbortError') return
            setPromoMaxDays(null)
            setPromoLookupError('Promocode lookup failed')
          }
        })()
      }, 280)
      return () => {
        ac.abort()
        window.clearTimeout(timer)
      }
    }, [apiOrigin, payMethod, promocode])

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
        <BacktestCreateUsdcIcon size={14} />
        USDC
        <span className="backtest-pay-btn-days">
          · {periodDays} day{periodDays === 1 ? '' : 's'}
        </span>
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
    ) : payMethod === 'promocode' ? (
      !promocode.trim()
        ? 'Enter a promocode'
        : promoLookupError
          ? promoLookupError
          : promoMaxDays == null
            ? 'Checking promocode…'
            : !promocodePeriodOk
              ? `Promocode covers up to ${promoMaxDays} day${promoMaxDays === 1 ? '' : 's'}`
              : isPro
                ? 'RUN BACKTEST'
                : 'PLAY'
    ) : payMethod === 'free' ? (
      isPro ? 'RUN FREE' : 'PLAY FREE'
    ) : (
      payUsdcLabel
    )

    const usdcShortfallLabel = usdcShortfall ? (
      <span className="backtest-pay-btn-usdc-label">
        Your balance: {usdcShortfall.have} USDC. Required {usdcShortfall.need}
        <BacktestCreateUsdcIcon size={14} />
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
    const invMarkHistRef = useRef<number[]>([])
    const yieldHistRef = useRef<number[]>([])
    const yieldBaseHistRef = useRef<number[]>([])
    const yieldMarkHistRef = useRef<number[]>([])
    const spotHistRef = useRef<number[]>([])
    const [proInvQuoteSeries, setProInvQuoteSeries] = useState<number[]>([])
    const [proInvBaseSeries, setProInvBaseSeries] = useState<number[]>([])
    const [proInvMarkSeries, setProInvMarkSeries] = useState<number[]>([])
    const [proYieldQuoteSeries, setProYieldQuoteSeries] = useState<number[]>([])
    const [proYieldBaseSeries, setProYieldBaseSeries] = useState<number[]>([])
    const [proYieldMarkSeries, setProYieldMarkSeries] = useState<number[]>([])
    const [proSpotSeries, setProSpotSeries] = useState<number[]>([])

    const resetProSeries = useCallback(() => {
      invHistRef.current = []
      invQuoteHistRef.current = []
      invMarkHistRef.current = []
      yieldHistRef.current = []
      yieldBaseHistRef.current = []
      yieldMarkHistRef.current = []
      spotHistRef.current = []
      liveRef.current = { base: 0, quote: 0, spot: 0 }
      livePnlRef.current = { quote: 0, base: 0 }
      setLiveSpot(null)
      setLivePnlQuote(null)
      setLivePnlBase(null)
      setProInvQuoteSeries([])
      setProInvBaseSeries([])
      setProInvMarkSeries([])
      setProYieldQuoteSeries([])
      setProYieldBaseSeries([])
      setProYieldMarkSeries([])
      setProSpotSeries([])
    }, [])
    const liveStreamActiveRef = useRef(false)
    const finishedSessionRef = useRef<string | null>(null)
    const pendingSessionsRef = useRef<BacktestCreateSession[]>([])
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

    const fetchCreateSessionByQueue = useCallback(
      async (qid: string): Promise<BacktestCreateSession | null> => {
        try {
          const res = await fetch(`${apiOrigin}/backtest/by-queue/${encodeURIComponent(qid)}`)
          if (!res.ok) return null
          return (await res.json()) as BacktestCreateSession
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
            const spotPx = liveRef.current.spot
            invMarkHistRef.current = [
              ...invMarkHistRef.current.slice(-(REEL_POINTS - 1)),
              liveRef.current.quote + liveRef.current.base * (spotPx > 0 ? spotPx : 0),
            ]
            setProInvBaseSeries(invHistRef.current.slice())
            setProInvQuoteSeries(invQuoteHistRef.current.slice())
            setProInvMarkSeries(invMarkHistRef.current.slice())
          }
          if (spot != null && spot > 0) {
            setLiveSpot(spot)
            spotHistRef.current = [...spotHistRef.current.slice(-(REEL_POINTS - 1)), spot]
            setProSpotSeries(spotHistRef.current.slice())
            if (
              invMarkHistRef.current.length > 0 &&
              invMarkHistRef.current.length === invQuoteHistRef.current.length &&
              invHistRef.current.length === invQuoteHistRef.current.length
            ) {
              const i = invMarkHistRef.current.length - 1
              invMarkHistRef.current = invMarkHistRef.current.slice()
              invMarkHistRef.current[i] =
                invQuoteHistRef.current[i] + invHistRef.current[i] * spot
              setProInvMarkSeries(invMarkHistRef.current.slice())
            }
            if (
              yieldMarkHistRef.current.length > 0 &&
              yieldMarkHistRef.current.length === yieldHistRef.current.length &&
              yieldBaseHistRef.current.length === yieldHistRef.current.length
            ) {
              const i = yieldMarkHistRef.current.length - 1
              yieldMarkHistRef.current = yieldMarkHistRef.current.slice()
              yieldMarkHistRef.current[i] =
                yieldHistRef.current[i] + yieldBaseHistRef.current[i] * spot
              setProYieldMarkSeries(yieldMarkHistRef.current.slice())
            }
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
            const spotPx = liveRef.current.spot
            yieldMarkHistRef.current = [
              ...yieldMarkHistRef.current.slice(-(REEL_POINTS - 1)),
              livePnlRef.current.quote + livePnlRef.current.base * (spotPx > 0 ? spotPx : 0),
            ]
            setProYieldQuoteSeries(yieldHistRef.current.slice())
            setProYieldBaseSeries(yieldBaseHistRef.current.slice())
            setProYieldMarkSeries(yieldMarkHistRef.current.slice())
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
              yieldMarkHistRef.current = [
                ...yieldMarkHistRef.current.slice(-(REEL_POINTS - 1)),
                total,
              ]
              setProYieldQuoteSeries(yieldHistRef.current.slice())
              setProYieldBaseSeries(yieldBaseHistRef.current.slice())
              setProYieldMarkSeries(yieldMarkHistRef.current.slice())
            }
          }
          const seed = spinSeedRef.current
          setReels({
            inventory: {
              frames: framesFromPrimary(
                'inventory',
                invMarkHistRef.current.length >= 2 ? invMarkHistRef.current : invQuoteHistRef.current,
                seed,
              ),
            },
            yield: {
              frames: framesFromPrimary(
                'yield',
                yieldMarkHistRef.current.length >= 2 ? yieldMarkHistRef.current : yieldHistRef.current,
                seed + 3,
              ),
            },
            spot: { frames: framesFromPrimary('spot', spotHistRef.current, seed + 7) },
          })
        })
      },
      [],
    )

    const applySession = useCallback(
      (s: BacktestCreateSession, { replaceReels = true }: { replaceReels?: boolean } = {}) => {
        finishedSessionRef.current = null
        setSessionId(s.session_id)
        setQueueId(s.queue_id)
        setSpinSeed(s.spin_seed)
        if (replaceReels && s.reels) setReels(s.reels)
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
        // Always seed from the (possibly handoff-updated) queue start balances.
        liveRef.current = { base: snapBase, quote: snapQuote, spot: 0 }
        livePnlRef.current = { quote: 0, base: 0 }
        setStartBaseAmt(snapBase)
        setStartQuoteAmt(snapQuote)
        setLiveBase(snapBase)
        setLiveQuote(snapQuote)
        setLiveSpot(null)
        setLivePnlQuote(null)
        setLivePnlBase(null)
        setRunning(true)
      },
      [baseAmt, quoteAmt],
    )

    // Queue status + Live attach via shared `/queue/stream` hub (one socket for the page).
    useEffect(() => {
      let cancelled = false
      let attachInFlight: string | null = null

      const attachProcessing = async (processingId: string) => {
        if (!processingId || processingId === queueIdRef.current) return
        if (attachInFlight === processingId) return
        attachInFlight = processingId
        try {
          const fromPendingIdx = pendingSessionsRef.current.findIndex(
            (s) => s.queue_id === processingId,
          )
          let session: BacktestCreateSession | null = null
          if (fromPendingIdx >= 0) {
            session = pendingSessionsRef.current.splice(fromPendingIdx, 1)[0] ?? null
          }
          if (!session) session = await fetchCreateSessionByQueue(processingId)
          if (cancelled || !session) return
          resetProSeries()
          applySession(session, { replaceReels: true })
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
        const nextPending = pendingSessionsRef.current[0]
        if (nextPending) {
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
          const watched = queueIdRef.current
          const items = Array.isArray(o.items) ? o.items : []
          if (watched && runningRef.current) {
            const mine = items.find(
              (row) =>
                row &&
                typeof row === 'object' &&
                (row as { id?: unknown }).id === watched,
            ) as { status?: unknown } | undefined
            const st = typeof mine?.status === 'string' ? mine.status : ''
            if (st === 'done' || st === 'failed') {
              finishCurrent(st, watched)
              if (processingId && processingId !== watched) void attachProcessing(processingId)
              return
            }
          }
          if (processingId) void attachProcessing(processingId)
          return
        }
        const id = typeof o.id === 'string' ? o.id : ''
        const status = typeof o.status === 'string' ? o.status : ''
        if (!id || !status) return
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

      const unsubscribe = backtestQueueStream.subscribe(onQueueEvent)
      return () => {
        cancelled = true
        unsubscribe()
      }
    }, [applySession, fetchCreateSessionByQueue, resetProSeries])

    // Live grind stream — same path as Backtest / offchain frontend.
    useEffect(() => {
      if (!running) {
        liveStreamActiveRef.current = false
        return
      }
      const ac = new AbortController()
      let buffer = ''
      liveStreamActiveRef.current = true

      let sawGrinding = false
      const applyLogPayload = (parsed: unknown) => {
        if (!parsed || typeof parsed !== 'object') return
        const o = parsed as Record<string, unknown>
        const status = typeof o.status === 'string' ? o.status : ''
        // End-of-run keepalives: ignore idle status unless this frame still carries tick fields.
        const base = numField(o, 'balance_base')
        const quote = numField(o, 'balance_quote')
        const spot = numField(o, 'spot_price')
        const pnlQuote = numField(o, 'pnl_quote')
        const pnlBase = numField(o, 'pnl_base')
        const hasTick =
          base != null || quote != null || spot != null || pnlQuote != null || pnlBase != null
        if (status === 'INITIALIZED' || status === 'NOT_INITIALIZED') {
          if (sawGrinding && !hasTick) return
          if (!hasTick) return
        }
        if (Object.keys(o).length === 0) return
        if (!hasTick) return
        if (status === 'GRINDING') sawGrinding = true
        liveStreamActiveRef.current = true
        pushLivePoint(base, quote, spot, pnlQuote, pnlBase, parseLogTime(o))
      }

      const run = async () => {
        while (!ac.signal.aborted) {
          try {
            // Snapshot can 504 for ~60s when Boss/grinder is wedged — don't block SSE.
            try {
              const snapAc = AbortSignal.any([ac.signal, AbortSignal.timeout(2500)])
              const latest = await fetch(`${apiOrigin}/logs`, {
                signal: snapAc,
                headers: { Accept: 'application/json' },
              })
              if (latest.ok) {
                const snap = await latest.json()
                const logs = snap && typeof snap === 'object' ? (snap as { logs?: unknown }).logs : null
                if (Array.isArray(logs) && logs.length) {
                  applyLogPayload(logs[logs.length - 1])
                } else {
                  applyLogPayload(snap)
                }
              }
            } catch {
              /* ignore snapshot errors / timeout */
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
    }, [apiOrigin, running, pushLivePoint, queueId])

    const startPlay = useCallback(async () => {
      if (payPhase !== 'idle') return
      setPayMenuOpen(false)
      setPayError('')
      setUsdcShortfall(null)
      setShowX402NetworkSwitch(false)

      if (quoteAmt <= 0 && baseAmt <= 0) {
        setPayError('Set base or quote stake first')
        toast.error('Set base or quote stake first')
        return
      }
      if (payMethod === 'promocode' && !promocode.trim()) {
        setPayError('Enter a promocode')
        toast.error('Enter a promocode')
        return
      }
      if (payMethod === 'promocode' && promoLookupError) {
        setPayError(promoLookupError)
        toast.error(promoLookupError)
        return
      }
      if (payMethod === 'promocode' && !promocodePeriodOk) {
        const msg =
          promoMaxDays == null
            ? 'Checking promocode…'
            : `Promocode covers up to ${promoMaxDays} day${promoMaxDays === 1 ? '' : 's'}`
        setPayError(msg)
        toast.error(msg)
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
      setSpinning(!keepWatching)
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
            console.warn('[backtest] USDC balance check failed', balanceErr)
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

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Payment-Method': payMethod,
          'X-Bid-Amount': String(playBidUsdc),
        }
        if (payMethod === 'promocode') {
          headers['X-Promocode'] = promocode.trim()
        }

        await sleep(keepWatching ? 200 : 900)
        setPayPhase('setting_up')
        if (!keepWatching) setSpinning(false)

        const res = await requestWithPayment(`${apiOrigin}/backtest/create`, {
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
            risk: arcadeRisk,
            return_percent: arcadeReturnPercent,
            loop_period: arcadeLoopPeriod,
            drawdown: arcadeDrawdown,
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
        const payload = data as BacktestCreateSession
        const session =
          Array.isArray(payload.sessions) && payload.sessions.length > 0
            ? payload.sessions[0]
            : payload
        if (keepWatching) {
          pendingSessionsRef.current.push(session)
          toast.success(
            `Queued · ${session.queue_id.slice(0, 8)}… · ${formatUsdcDisplay(playBidUsdc)} USDC · ${PAY_METHOD_LABEL[payMethod]}`,
          )
        } else {
          // If another job is already grinding, watch that and park this play in pending.
          const items = await fetchQueueItems()
          const processing = items.find((item) => item.status === 'processing')
          if (processing && processing.id !== session.queue_id) {
            pendingSessionsRef.current.push(session)
            const liveSession = await fetchCreateSessionByQueue(processing.id)
            resetProSeries()
            if (liveSession) applySession(liveSession, { replaceReels: true })
            else applySession(session, { replaceReels: true })
            toast.success(
              `Queued · ${session.queue_id.slice(0, 8)}… · watching ${processing.id.slice(0, 8)}…`,
            )
          } else {
            resetProSeries()
            const liveFrom = session.period_start
              ? Date.parse(session.period_start)
              : Date.parse(`${from}T00:00:00Z`)
            setLiveSimTime(liveFrom)
            applySession(session, { replaceReels: true })
            toast.success(
              `Backtest live · queue ${session.queue_id.slice(0, 8)}… · ${PAY_METHOD_LABEL[payMethod]}`,
            )
          }
        }
        setSpinning(false)
        setPayPhase('idle')
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Backtest request failed'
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
      promocodePeriodOk,
      promoLookupError,
      promoMaxDays,
      quoteAmt,
      baseAmt,
      baseAsset,
      quoteAsset,
      arcadeRisk,
      arcadeReturnPercent,
      arcadeLoopPeriod,
      arcadeDrawdown,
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
      fetchQueueItems,
      fetchCreateSessionByQueue,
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
        // offsetHeight ignores the absolute asset list; scrollHeight can inflate
        // when the menu is open and overflow is visible.
        const h = Math.ceil(body.offsetHeight)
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

    useEffect(() => {
      if (!arcadeBellyFlipped) setArcadeTuneOpen(false)
    }, [arcadeBellyFlipped])

    const [invReelSplitHover, setInvReelSplitHover] = useState(false)
    const [invReelSplitPin, setInvReelSplitPin] = useState(false)
    const [yieldReelSplitHover, setYieldReelSplitHover] = useState(false)
    const [yieldReelSplitPin, setYieldReelSplitPin] = useState(false)
    const arcadeInvMarkSeries =
      proInvMarkSeries.length >= 2
        ? proInvMarkSeries
        : markQuoteSeries(
            seriesOrFrame(proInvQuoteSeries, reels.inventory?.frames, 0),
            seriesOrFrame(proInvBaseSeries, reels.inventory?.frames, 1),
            seriesOrFrame(proSpotSeries, reels.spot?.frames, 0),
          )
    const arcadeYieldMarkSeries =
      proYieldMarkSeries.length >= 2
        ? proYieldMarkSeries
        : markQuoteSeries(
            seriesOrFrame(proYieldQuoteSeries, reels.yield?.frames, 0),
            seriesOrFrame(proYieldBaseSeries, reels.yield?.frames, 1),
            seriesOrFrame(proSpotSeries, reels.spot?.frames, 0),
          )

    return (
      <div className="backtest-create-page is-arcade">
        <header className="backtest-create-heading">
          <button
            type="button"
            className="backtest-page-how-it-works"
            onClick={() => setIsHowItWorksOpen(true)}
          >
            how it works
          </button>
          <h1 className="backtest-create-title">Backtest</h1>
          <p className="backtest-create-sub">Grinder Simulations for filling Fact Sheet</p>
        </header>
        <BacktestHowItWorksModal
          isOpen={isHowItWorksOpen}
          onClose={() => setIsHowItWorksOpen(false)}
        />

        <div className="backtest-create-mode-stage">
        <div
          className="backtest-create-machine"
          aria-label={isPro ? 'Backtest workspace' : 'Backtest machine'}
        >
          <div className="backtest-create-machine-chrome" aria-hidden />
          <div className="backtest-create-xform-flash" aria-hidden />
          <div className="backtest-create-xform-sparks" aria-hidden />
          <div className={`backtest-create-reels${isPro ? ' is-pro-charts' : ''}`}>
            <div className="backtest-create-reel is-spot" aria-hidden={isPro}>
              <div className="backtest-create-reel-tag">Spot price</div>
              <ReelChart
                kind="spot"
                seed={spinSeed + 7}
                spinning={spinning}
                frames={reels.spot?.frames}
                leftSeries={proSpotSeries}
                leftStroke="#ff69b4"
                valueHeader={spotPriceHeader}
                valueLines={spotArcadeLines}
              />
            </div>
            <div className="backtest-create-reel is-inventory">
              <div className="backtest-create-reel-tag">Inventory</div>
              <div className="backtest-create-reel-swap">
                <div className={`backtest-create-reel-swap-pane${isPro ? ' is-active' : ''}`} aria-hidden={!isPro}>
                  <ProChart
                    kind="inventory"
                    seed={spinSeed}
                    leftSeries={proInvQuoteSeries}
                    rightSeries={proInvBaseSeries}
                    leftStroke="#38bdf8"
                    rightStroke="#7dd3fc"
                    valueLines={inventoryLines}
                  />
                </div>
                <div className={`backtest-create-reel-swap-pane${!isPro ? ' is-active' : ''}`} aria-hidden={isPro}>
                  <ReelChart
                    kind="inventory"
                    seed={spinSeed}
                    spinning={spinning}
                    frames={reels.inventory?.frames}
                    leftSeries={proInvQuoteSeries}
                    rightSeries={proInvBaseSeries}
                    markSeries={arcadeInvMarkSeries}
                    splitSeries
                    splitActive={invReelSplitHover || invReelSplitPin}
                    onSplitHover={setInvReelSplitHover}
                    onSplitToggle={() => setInvReelSplitPin((v) => !v)}
                    leftStroke="#38bdf8"
                    rightStroke="#7dd3fc"
                    valueLines={inventoryLines}
                  />
                </div>
              </div>
            </div>
            <div className="backtest-create-reel is-yield">
              <div className="backtest-create-reel-tag">Yield</div>
              <div className="backtest-create-reel-swap">
                <div className={`backtest-create-reel-swap-pane${isPro ? ' is-active' : ''}`} aria-hidden={!isPro}>
                  <ProChart
                    kind="yield"
                    seed={spinSeed + 3}
                    leftSeries={proYieldQuoteSeries}
                    rightSeries={proYieldBaseSeries}
                    leftStroke="#4ade80"
                    rightStroke="#86efac"
                    valueLines={yieldLines}
                  />
                </div>
                <div className={`backtest-create-reel-swap-pane${!isPro ? ' is-active' : ''}`} aria-hidden={isPro}>
                  <ReelChart
                    kind="yield"
                    seed={spinSeed + 3}
                    spinning={spinning}
                    frames={reels.yield?.frames}
                    leftSeries={proYieldQuoteSeries}
                    rightSeries={proYieldBaseSeries}
                    markSeries={arcadeYieldMarkSeries}
                    splitSeries
                    splitActive={yieldReelSplitHover || yieldReelSplitPin}
                    onSplitHover={setYieldReelSplitHover}
                    onSplitToggle={() => setYieldReelSplitPin((v) => !v)}
                    leftStroke="#4ade80"
                    rightStroke="#86efac"
                    valueLines={yieldLines}
                  />
                </div>
              </div>
            </div>

            <div
              className="backtest-create-timebar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(timeBar.pct)}
              aria-label="Backtest time progress"
            >
              <div className="backtest-create-timebar-tags">
                <span className="backtest-create-timebar-end-tag">from</span>
                <span className="backtest-create-timebar-end-tag">to</span>
              </div>
              <div className="backtest-create-timebar-track">
                <div className="backtest-create-timebar-fill" style={{ width: `${timeBar.pct}%` }} />
                <div className="backtest-create-timebar-thumb" style={{ left: `${timeBar.pct}%` }} />
              </div>
              <div className="backtest-create-timebar-ends">
                <span>{timeBar.startLabel}</span>
                <span className="backtest-create-timebar-mid">
                  <span
                    className="backtest-create-timebar-now"
                    title={queueId ? `queue ${queueId}` : undefined}
                  >
                    {timeBar.nowLabel || '—'}
                  </span>
                </span>
                <span>{timeBar.endLabel}</span>
              </div>
            </div>
          </div>

          <div
            ref={bellySwapRef}
            className={`backtest-create-belly-swap${isPro ? ' is-pro-flat' : ' is-arcade-hatch'}${
              !isPro && arcadeBellyFlipped ? ' is-open' : ''
            }`}
          >
            <div className="backtest-create-belly-stage">
              <div className="backtest-create-trust-prism">
                {/* Top face = motto board (full width) */}
                {!isPro ? (
                  <div className="backtest-create-trust-prism-face is-top" aria-hidden={arcadeBellyFlipped}>
                    <button
                      type="button"
                      className="backtest-create-trust-board-plate"
                      onClick={() => setArcadeBellyFlipped(true)}
                      disabled={arcadeBellyFlipped}
                      aria-label="Rotate board to edit parameters"
                    >
                      <span className="backtest-create-trust-board-bolt is-tl" aria-hidden />
                      <span className="backtest-create-trust-board-bolt is-tr" aria-hidden />
                      <span className="backtest-create-trust-board-bolt is-bl" aria-hidden />
                      <span className="backtest-create-trust-board-bolt is-br" aria-hidden />
                      <p className="backtest-create-trust-board-motto">
                        <svg
                          className="backtest-create-trust-board-die"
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
                          className="backtest-create-trust-board-die"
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
                      <span className="backtest-create-trust-board-hint">tap to disable random fill</span>
                    </button>
                  </div>
                ) : null}

                {/* Front face = parameter panel */}
                <div
                  className="backtest-create-trust-prism-face is-front backtest-create-controls is-active"
                  aria-hidden={!isPro && !arcadeBellyFlipped}
                >
                  <div
                    className={`backtest-create-trust-prism-face-body${!isPro ? ' has-risk' : ''}`}
                    ref={prismFrontBodyRef}
                  >
                    <div className="backtest-create-controls-col backtest-create-controls-col--period">
                      <div className="backtest-create-field">
                        <div className="backtest-create-field-label-row">
                          <span className="backtest-create-field-label">From</span>
                          <button
                            type="button"
                            className="backtest-create-date-die"
                            disabled={controlsLocked}
                            aria-label="Pick random period"
                            title="Random period"
                            onClick={rollRandomPeriod}
                          >
                            <ArcadeDateDieIcon />
                          </button>
                        </div>
                        <input
                          className="backtest-create-field-input backtest-create-date"
                          type="date"
                          lang="en-CA"
                          value={from}
                          max={to}
                          disabled={controlsLocked}
                          onChange={(e) => setFrom(e.target.value)}
                        />
                      </div>
                      <div className="backtest-create-field">
                        <div className="backtest-create-field-label-row">
                          <span className="backtest-create-field-label">To</span>
                          <button
                            type="button"
                            className="backtest-create-date-today"
                            disabled={controlsLocked || to === yesterday}
                            aria-label="Set end date to today"
                            title="Today"
                            onClick={() => setTo(yesterday)}
                          >
                            <span className="backtest-create-date-today-label">TODAY</span>
                          </button>
                        </div>
                        <input
                          className="backtest-create-field-input backtest-create-date"
                          type="date"
                          lang="en-CA"
                          value={to}
                          min={from}
                          max={yesterday}
                          disabled={controlsLocked}
                          onChange={(e) => setTo(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="backtest-create-controls-col backtest-create-controls-col--balances">
                      <StepperField
                        label="Base"
                        value={baseAmt}
                        onChange={setBaseAmt}
                        step={0.01}
                        decimals={4}
                        min={0}
                        max={1e6}
                        disabled={controlsLocked}
                        asset={baseAsset}
                        assets={baseAssets}
                        assetIcons={assetIcons}
                        onAssetChange={setBaseAsset}
                        variant={mode}
                      />
                      <StepperField
                        label="Quote"
                        value={quoteAmt}
                        onChange={setQuoteAmt}
                        step={1}
                        decimals={2}
                        min={0}
                        max={1e9}
                        disabled={controlsLocked}
                        asset={quoteAsset}
                        assets={quoteAssets}
                        assetIcons={assetIcons}
                        onAssetChange={setQuoteAsset}
                        variant={mode}
                      />
                    </div>

                    {!isPro ? (
                      <div className="backtest-create-risk-stack">
                        <div className="backtest-create-controls-col backtest-create-controls-col--risk">
                          <ArcadeRiskFader
                            value={arcadeRisk}
                            onChange={setArcadeRisk}
                            disabled={controlsLocked}
                          />
                        </div>
                        <div className="backtest-create-tune-actions">
                          <button
                            type="button"
                            className={`backtest-create-trust-tune-btn${arcadeTuneOpen ? ' is-open' : ''}`}
                            onClick={() => setArcadeTuneOpen((o) => !o)}
                            disabled={controlsLocked}
                            aria-expanded={arcadeTuneOpen}
                            aria-controls="backtest-create-tune-panel"
                            aria-label={arcadeTuneOpen ? 'Hide tune panel' : 'Show tune panel'}
                            title={arcadeTuneOpen ? 'Hide tune' : 'Tune'}
                          >
                            <span className="backtest-create-trust-tune-btn-label">TUNE</span>
                            <GraiUiCaret className="backtest-create-trust-tune-btn-caret" />
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {!isPro ? (
            <div
              id="backtest-create-tune-panel"
              className={`backtest-create-tune-screen${arcadeTuneOpen && arcadeBellyFlipped ? ' is-open' : ''}`}
              aria-hidden={!arcadeTuneOpen || !arcadeBellyFlipped}
            >
              <div className="backtest-create-tune-screen-inner">
                <div className="backtest-create-controls-col backtest-create-controls-col--scrolls">
                  <div className="backtest-create-scroll-fader-row">
                    <ArcadeScrollFader
                      label="ROI per grind"
                      value={arcadeReturnPercent}
                      min={1.0}
                      max={1.01}
                      step={0.0001}
                      format={(n) => `${((n - 1) * 100).toFixed(2)}%`}
                      onChange={setArcadeReturnPercent}
                      disabled={controlsLocked || !arcadeTuneOpen}
                      wellTone="probability"
                    />
                    <div
                      className="backtest-create-scroll-fader-aside"
                      aria-live="polite"
                      title="Higher ROI → lower grind probability"
                    >
                      <div className="backtest-create-scroll-fader-aside-copy">
                        <span className="backtest-create-scroll-fader-aside-kicker">grind</span>
                        <span className="backtest-create-scroll-fader-aside-line">probability</span>
                      </div>
                      <span className="backtest-create-scroll-fader-aside-value">
                        {(() => {
                          const lo = 1.0
                          const hi = 1.01
                          const t = Math.min(1, Math.max(0, (arcadeReturnPercent - lo) / (hi - lo)))
                          // 95% @ min ROI → 5% @ max ROI, exponential decay
                          const k = Math.log(95 / 5)
                          return `${Math.round(95 * Math.exp(-k * t))}%`
                        })()}
                      </span>
                    </div>
                  </div>
                  <div className="backtest-create-scroll-fader-row">
                    <ArcadeScrollFader
                      label="Loop period"
                      value={arcadeLoopPeriod}
                      min={1}
                      max={300}
                      step={1}
                      format={(n) =>
                        `${Math.round(n)} ${Math.round(n) === 1 ? 'second' : 'seconds'}`
                      }
                      onChange={setArcadeLoopPeriod}
                      disabled={controlsLocked || !arcadeTuneOpen}
                      tickEveryStep
                    />
                    <div
                      className="backtest-create-scroll-fader-aside backtest-create-scroll-fader-aside--rate"
                      aria-live="polite"
                      title="Faster loop → more grinds per hour"
                    >
                      <span className="backtest-create-scroll-fader-aside-value backtest-create-scroll-fader-aside-value--rate">
                        {Math.round(3600 / Math.max(arcadeLoopPeriod, 1))}
                      </span>
                      <div className="backtest-create-scroll-fader-aside-copy backtest-create-scroll-fader-aside-copy--frac">
                        <span className="backtest-create-scroll-fader-aside-kicker">grinds</span>
                        <span className="backtest-create-scroll-fader-aside-frac" aria-hidden />
                        <span className="backtest-create-scroll-fader-aside-line">hour</span>
                      </div>
                    </div>
                  </div>
                  <div className="backtest-create-scroll-fader-row">
                    <ArcadeScrollFader
                      label="Allowed price drawdown"
                      value={arcadeDrawdown}
                      min={0.05}
                      max={0.99}
                      step={0.01}
                      format={(n) => `${Math.round(n * 100)}%`}
                      onChange={setArcadeDrawdown}
                      disabled={controlsLocked || !arcadeTuneOpen}
                    />
                    <div
                      className="backtest-create-scroll-fader-aside backtest-create-scroll-fader-aside--note"
                      title="Drawdown applies only on half and low inventory risk"
                    >
                      <div className="backtest-create-scroll-fader-aside-copy">
                        <span className="backtest-create-scroll-fader-aside-kicker">works only on</span>
                        <span className="backtest-create-scroll-fader-aside-line">half & low risks</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <div
            className={`backtest-create-pay-block${isPro ? ' is-bare' : ''}${
              !isPro && arcadeTuneOpen && arcadeBellyFlipped ? ' is-tune-open' : ''
            }`}
          >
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
                          {PAY_METHODS.map((m) => (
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
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div
                    className={`backtest-promocode-inline-wrap backtest-promocode-inline-wrap--in-actions${
                      payMethod === 'promocode' ? ' is-open' : ''
                    }`}
                    aria-hidden={payMethod !== 'promocode'}
                  >
                    <div className="backtest-promocode-inline-body">
                      <div className="backtest-promocode-inline">
                        <input
                          id="backtest-promocode-inline"
                          type="text"
                          className="backtest-promo-input"
                          value={promocode}
                          onChange={(e) => setPromocode(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void startPlay()
                            }
                          }}
                          placeholder="Enter promocode"
                          autoComplete="off"
                          spellCheck={false}
                          aria-label="Promocode"
                          disabled={payBusy || payMethod !== 'promocode'}
                          tabIndex={payMethod === 'promocode' ? 0 : -1}
                        />
                      </div>
                    </div>
                  </div>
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
                      (payMethod === 'promocode' && !promocodeReady) ||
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
                      void startPlay()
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

  return BacktestCreate
})()

/** Backtest x402 SVM accepts only Solana mainnet (CAIP-2 genesis). */
const X402_SOLANA_MAINNET = `solana:${SOLANA_MAINNET_GENESIS}` as const
/** Whitelisted EVM chains for backtest x402 (Ethereum, Base, Arbitrum, Polygon). */
const X402_EVM_CHAIN_IDS = [1, 8453, 42161, 137] as const
type X402EvmChainId = (typeof X402_EVM_CHAIN_IDS)[number]
const X402_BASE_CHAIN_ID = 8453
function isX402EvmChainId(chainId: number | undefined | null): chainId is X402EvmChainId {
  return (
    typeof chainId === 'number' &&
    (X402_EVM_CHAIN_IDS as readonly number[]).includes(chainId)
  )
}
const QUEUE_VISIBLE_COUNT = 9
/** Minimum custom / paid queue bid (USDC). */
const MIN_QUEUE_BID_USDC = 1

function parseBidUsdcAmount(raw: string): number | null {
  const n = Number(raw.trim())
  if (!Number.isFinite(n)) return null
  return n
}

function isValidQueueBidAmount(raw: string): boolean {
  const n = parseBidUsdcAmount(raw)
  return n !== null && n >= MIN_QUEUE_BID_USDC
}

/** Native Circle USDC on x402-whitelisted EVM chains. */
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

function formatUsdcDisplay(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '0'
  if (amount >= 100) return amount.toFixed(2)
  if (amount >= 1) return amount.toFixed(2)
  return amount.toFixed(4).replace(/\.?0+$/, '') || '0'
}

async function fetchEvmUsdcBalance(chainId: number, owner: `0x${string}`): Promise<number> {
  const token = X402_USDC_BY_CHAIN[chainId]
  const chain = X402_VIEM_CHAIN[chainId]
  if (!token || !chain) return 0
  // Use the app’s configured RPC (env + publicnode fallbacks), not bare http().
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

/** USDC balance on the network x402 will charge (matches `walletNetwork` / connected chain). */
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
  // Fallback: connected EVM x402 chain, then Solana.
  if (params.chainId && X402_USDC_BY_CHAIN[params.chainId] && params.evmAddress) {
    return fetchEvmUsdcBalance(params.chainId, params.evmAddress as `0x${string}`)
  }
  if (params.solanaAddress && params.solanaConnection) {
    return fetchSolanaUsdcBalance(params.solanaConnection, params.solanaAddress)
  }
  return 0
}

const USDC_ICON_URL = 'https://assets.coingecko.com/coins/images/6319/small/usdc.png'

function BacktestUsdcTickerIcon({ size = 14 }: { size?: number }) {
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

type BacktestQueueItem = {
  id: string
  base: string
  quote: string
  dateFrom: string
  dateTo: string
  periodDuration: string
  riskLabel: string
  baseAmount: string
  quoteAmount: string
  /** Full creator wallet address (EVM-style demo) */
  creatorAddress: string
  usdcPaid: string
  status?: string
}

type ApiQueueItem = {
  id: string
  base_asset: string
  quote_asset: string
  period_start: string
  period_end: string
  base_balance_start: string | number
  quote_balance_start: string | number
  priority_usdc: string | number
  creator_address: string
  status?: string
  risk?: string | null
}

type ApiHistoryItem = {
  id: string
  base_asset: string
  quote_asset: string
  period_start: string
  period_end: string
  base_balance_start: string | number
  base_balance_end: string | number
  quote_balance_start: string | number
  quote_balance_end: string | number
  pnl_base: string | number
  pnl_quote: string | number
  priority_usdc?: string | number
  creator_address: string
  risk?: string | null
  return_percent?: string | number | null
  loop_period?: string | number | null
  notional?: string | number | null
  drawdown?: string | number | null
  spot_price_end?: string | number | null
}

type BacktestHistoryItem = {
  id: string
  pair: string
  baseAsset: string
  quoteAsset: string
  period: string
  periodDuration: string
  riskLabel: string
  tuneRoi: string
  tuneLoop: string
  tuneDrawdown: string
  baseStart: string
  baseEnd: string
  baseEndUsd: string
  quoteStart: string
  quoteEnd: string
  quoteEndUsd: string
  pnlBase: string
  pnlQuote: string
  pnlBasePct: string
  pnlQuotePct: string
  priorityUsdc: string
  creatorAddress: string
}

type ApiHealth = {
  status: string
  backtest_price?: string
  grinder_id?: string
}

function shortenCreatorAddress(addr: string, head = 6, tail = 4) {
  const t = addr.trim()
  if (t.length <= head + tail + 1) return t
  return `${t.slice(0, head)}…${t.slice(-tail)}`
}

/** Normalize arcade / API risk tokens for history cards (default half = fader rest). */
function formatHistoryRiskLabel(raw: unknown): string {
  const key = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
  if (key === 'high' || key === 'high_risk') return 'high'
  if (key === 'low' || key === 'low_risk') return 'low'
  if (key === 'med' || key === 'medium' || key === 'half' || key === 'half_risk') return 'half'
  return 'half'
}

function formatHistoryTune(h: ApiHistoryItem): Pick<
  BacktestHistoryItem,
  'tuneRoi' | 'tuneLoop' | 'tuneDrawdown'
> {
  const rp = Number(h.return_percent ?? 1.004)
  const lp = Number(h.loop_period ?? 1)
  const dd = Number(h.drawdown ?? 0.99)
  const roiPct = Number.isFinite(rp) ? ((rp - 1) * 100).toFixed(2) : '—'
  const loopSec = Number.isFinite(lp) ? `${Math.round(lp)}s` : '—'
  const drawdownPct = Number.isFinite(dd) ? `${Math.round(dd * 100)}%` : '—'
  return {
    tuneRoi: roiPct === '—' ? '—' : `${roiPct}%`,
    tuneLoop: loopSec,
    tuneDrawdown: drawdownPct,
  }
}

function mapApiQueueItem(q: ApiQueueItem): BacktestQueueItem {
  const dateFrom = toDateOnly(q.period_start)
  const dateTo = toDateOnly(q.period_end)
  const days = daysInclusive(dateFrom, dateTo)
  return {
    id: q.id,
    base: q.base_asset,
    quote: q.quote_asset,
    dateFrom,
    dateTo,
    periodDuration: days === 1 ? '1 day' : `${days} days`,
    riskLabel: formatHistoryRiskLabel(q.risk),
    baseAmount: toAmountString(q.base_balance_start),
    quoteAmount: toAmountString(q.quote_balance_start),
    creatorAddress: q.creator_address,
    usdcPaid: toAmountString(q.priority_usdc, 2),
    status: q.status,
  }
}

function isActiveQueueStatus(status: string | undefined): boolean {
  return status === 'pending' || status === 'processing'
}

/** Map API queue rows → active cards (processing first). Used by `/queue` and SSE snapshot. */
function activeQueueFromApiItems(payload: unknown[]): BacktestQueueItem[] {
  const allMapped = payload.map((item) => mapApiQueueItem(item as ApiQueueItem))
  return allMapped
    .filter((item) => isActiveQueueStatus(item.status))
    .sort((a, b) => {
      if (a.status === 'processing' && b.status !== 'processing') return -1
      if (b.status === 'processing' && a.status !== 'processing') return 1
      return 0
    })
}

function queueItemsEqual(a: BacktestQueueItem[], b: BacktestQueueItem[]) {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.status !== y.status ||
      x.usdcPaid !== y.usdcPaid ||
      x.base !== y.base ||
      x.quote !== y.quote ||
      x.dateFrom !== y.dateFrom ||
      x.dateTo !== y.dateTo ||
      x.periodDuration !== y.periodDuration ||
      x.riskLabel !== y.riskLabel ||
      x.baseAmount !== y.baseAmount ||
      x.quoteAmount !== y.quoteAmount ||
      x.creatorAddress !== y.creatorAddress
    ) {
      return false
    }
  }
  return true
}

function toDateOnly(value: string) {
  if (!value) return ''
  const d = new Date(value)
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
  return value.slice(0, 10)
}

function toAmountString(value: string | number, fractionDigits = 8) {
  const n = Number(value)
  if (Number.isFinite(n)) {
    return n.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: fractionDigits,
    })
  }
  return String(value)
}

/** Compact amount for tight history-card cells. */
function toCompactAmount(value: string | number) {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  const abs = Math.abs(n)
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 4 : 6
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  })
}

function isUsdQuoteAsset(asset: string) {
  const sym = asset.trim().toUpperCase()
  return sym === 'USDT' || sym === 'USDC' || sym === 'USD' || sym === 'DAI' || sym === 'BUSD'
}

function toUsdAmount(value: number) {
  if (!Number.isFinite(value)) return '—'
  return value.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function historyEndUsd(amount: string | number, usd: number | null) {
  if (usd == null) return '—'
  const n = Number(amount)
  if (!Number.isFinite(n)) return '—'
  return toUsdAmount(usd)
}

function pnlToneClass(value: string | number) {
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''))
  if (!Number.isFinite(n) || n <= 0) return ''
  return 'is-pnl-pos'
}

function parseAmount(value: string | number) {
  return typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''))
}

/** PnL as % of end balance for that asset. */
function pnlPctOfEnd(pnl: string | number, endBalance: string | number) {
  const p = parseAmount(pnl)
  const end = parseAmount(endBalance)
  if (!Number.isFinite(p) || !Number.isFinite(end) || end === 0) return '—'
  const pct = (p / Math.abs(end)) * 100
  const formatted = pct.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
  if (pct > 0) return `+${formatted}%`
  return `${formatted}%`
}

function normalizeUsdcAmount(raw: string | undefined, fallback = '1') {
  if (!raw) return fallback
  const cleaned = raw.replace(/^\$/, '').trim()
  const n = Number(cleaned)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return String(n)
}

/** Single-flight `/health` — StrictMode remounts share one in-flight request. */
let defaultBidPriceFetch: Promise<string> | null = null
function fetchDefaultBidPriceUsdc(): Promise<string> {
  if (!defaultBidPriceFetch) {
    defaultBidPriceFetch = (async () => {
      try {
        const response = await fetch(`${BACKTEST_API_ORIGIN}/health`)
        if (!response.ok) return '1'
        const payload = (await response.json()) as ApiHealth
        return normalizeUsdcAmount(payload.backtest_price, '1')
      } catch {
        return '1'
      }
    })()
  }
  return defaultBidPriceFetch
}

function parseInputDate(s: string) {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1))
}

function formatInputDate(d: Date) {
  return d.toISOString().slice(0, 10)
}

function shiftInputDate(iso: string, days: number) {
  const d = parseInputDate(iso)
  d.setUTCDate(d.getUTCDate() + days)
  return formatInputDate(d)
}

/** Inclusive random YYYY-MM-DD between minIso and maxIso (UTC days). */
function randomInputDate(minIso: string, maxIso: string) {
  const lo = parseInputDate(minIso)
  const hi = parseInputDate(maxIso)
  if (hi.getTime() <= lo.getTime()) return formatInputDate(lo)
  const span = Math.round((hi.getTime() - lo.getTime()) / 86400000)
  const pick = Math.floor(Math.random() * (span + 1))
  lo.setUTCDate(lo.getUTCDate() + pick)
  return formatInputDate(lo)
}

function daysInclusive(from: string, to: string) {
  const a = parseInputDate(from)
  const b = parseInputDate(to)
  const diff = Math.round((b.getTime() - a.getTime()) / 86400000)
  return Math.max(1, diff + 1)
}

function ArcadeDateDieIcon() {
  return (
    <svg className="backtest-create-date-die-icon" viewBox="0 0 32 32" aria-hidden="true">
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
  )
}

function sanitizeDecimalInput(raw: string) {
  const v = raw.replace(/[^\d.]/g, '')
  const [int, dec] = v.split('.')
  return dec !== undefined ? `${int}.${dec.slice(0, 12)}` : int
}

function chunkArray<T>(arr: T[], size: number) {
  if (size <= 0) return [arr]
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function formatBacktestApiError(data: unknown, status: number): string {
  if (typeof data === 'string' && data.trim()) {
    const trimmed = data.trim()
    if (/insufficient eth for gas|facilitator_insufficient_gas|facilitator low gas/i.test(trimmed)) {
      return 'facilitator low gas'
    }
    return trimmed
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    const code = typeof o.code === 'string' ? o.code : ''
    if (code === 'promocode_missing') return 'Promocode is required. Enter a code in the field.'
    if (code === 'promocode_invalid') return 'Invalid promocode. Check the code and try again.'

    const message = typeof o.message === 'string' ? o.message.trim() : ''
    const error = typeof o.error === 'string' ? o.error.trim() : ''
    const detailStr = typeof o.detail === 'string' ? o.detail.trim() : ''
    const invalidMessage =
      typeof o.invalidMessage === 'string'
        ? o.invalidMessage.trim()
        : typeof o.invalid_message === 'string'
          ? o.invalid_message.trim()
          : ''
    const facilitatorMessage =
      typeof o.facilitator_message === 'string' ? o.facilitator_message.trim() : ''
    const blob = `${error} ${message} ${detailStr} ${invalidMessage} ${facilitatorMessage}`

    if (
      error === 'facilitator_low_gas' ||
      /insufficient eth for gas|facilitator_insufficient_gas|facilitator low gas/i.test(blob)
    ) {
      return 'facilitator low gas'
    }

    if (error === 'settlement_failed') {
      if (/insufficient funds|have 0 want/i.test(`${message} ${facilitatorMessage}`)) {
        return 'facilitator low gas'
      }
      if (message) return message
      return facilitatorMessage || 'Payment settlement failed. Try again.'
    }

    if (invalidMessage) return invalidMessage
    if (message) return message
    if (error) return error

    const detail = o.detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) {
      return detail
        .map((item) => {
          if (typeof item === 'string') return item
          if (item && typeof item === 'object' && 'msg' in item && typeof (item as { msg: unknown }).msg === 'string') {
            return (item as { msg: string }).msg
          }
          try {
            return JSON.stringify(item)
          } catch {
            return String(item)
          }
        })
        .join('; ')
    }

    const facilitatorResponse = o.facilitator_response
    if (facilitatorResponse && typeof facilitatorResponse === 'object') {
      const fr = facilitatorResponse as Record<string, unknown>
      if (typeof fr.invalidMessage === 'string' && fr.invalidMessage.trim()) {
        return fr.invalidMessage.trim()
      }
      if (typeof fr.message === 'string' && fr.message.trim()) return fr.message.trim()
    }

    // Bare/empty 402 after a signed attempt (SDK often strips the verify reason).
    if (status === 402) {
      return 'facilitator low gas'
    }
  }
  if (status === 402) return 'facilitator low gas'
  return `Request failed (${status})`
}

function BacktestPage() {
  const { warmEvmStack } = useWalletContext()
  const activeWallet = useActiveWallet()
  const [queueColumns, setQueueColumns] = useState(3)
  const [queueBidValues, setQueueBidValues] = useState<Record<string, string>>({})
  const [queueBidCustomOpen, setQueueBidCustomOpen] = useState<Record<string, boolean>>({})
  const [queueBidBusy, setQueueBidBusy] = useState<Record<string, boolean>>({})
  const [defaultBidPrice, setDefaultBidPrice] = useState('1')
  const [queueItems, setQueueItems] = useState<BacktestQueueItem[]>([])
  const [queueSearch, setQueueSearch] = useState('')
  const [queueSearchOpen, setQueueSearchOpen] = useState(false)
  const [queueView, setQueueView] = useState<'queue' | 'history'>('queue')
  const [queueLoading, setQueueLoading] = useState(true)
  const [queueError, setQueueError] = useState('')
  const [priorityTotals, setPriorityTotals] = useState({
    queue_usdc: 0,
    stack_usdc: 0,
    total_usdc: 0,
  })
  const [copiedHistoryId, setCopiedHistoryId] = useState('')
  const [copiedCreatorKey, setCopiedCreatorKey] = useState('')
  const [historyItems, setHistoryItems] = useState<BacktestHistoryItem[]>([])
  const [historyPage, setHistoryPage] = useState(0)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const queueScrollerRef = useRef<HTMLDivElement>(null)
  const queueWrapRef = useRef<HTMLDivElement>(null)
  const queueWrapAnimFromRef = useRef<number | null>(null)
  const queueSearchInputRef = useRef<HTMLInputElement>(null)
  const queueSearchWrapRef = useRef<HTMLDivElement>(null)
  const queueSearchToggleRef = useRef<HTMLButtonElement>(null)
  const queueSearchWasOpenRef = useRef(false)
  const solanaWallet = useSolanaWallet()
  const evmWallet = useEvmWallet()
  const { walletClient } = useEvmWalletClient()
  const isEvmConnected = evmWallet.isConnected
  const evmAccountAddress = evmWallet.address
  const chainId = evmWallet.chainId

  useEffect(() => {
    warmEvmStack()
  }, [warmEvmStack])

  const evmWalletNetwork = useMemo(() => (chainId ? `eip155:${chainId}` : null), [chainId])
  const preferSolanaPayment = useMemo(() => {
    if (!solanaWallet.isConnected || !solanaWalletWalletSignerReady(solanaWallet.signTransaction)) {
      return false
    }
    // Only prefer Solana when the header cluster is mainnet (x402 accept).
    if (solanaWallet.cluster !== 'mainnet-beta') return false
    // Connected EVM on a whitelisted chain (e.g. Arbitrum) — charge that network’s USDC,
    // not Solana, unless the header explicitly selected Solana as the active wallet.
    if (
      (isEvmConnected || evmWallet.isConnected) &&
      isX402EvmChainId(chainId) &&
      activeWallet.chainType !== 'solana'
    ) {
      return false
    }
    // Prefer Solana when it's the active wallet, or when no EVM signer is ready.
    if (activeWallet.chainType === 'solana') return true
    if (!(isEvmConnected || evmWallet.isConnected || activeWallet.chainType === 'evm')) return true
    return false
  }, [
    activeWallet.chainType,
    chainId,
    evmWallet.isConnected,
    isEvmConnected,
    solanaWallet.cluster,
    solanaWallet.isConnected,
    solanaWallet.signTransaction,
  ])
  const walletNetwork = useMemo(() => {
    if (preferSolanaPayment) return X402_SOLANA_MAINNET
    // Stay on the header wallet network when it is already x402-supported.
    if (evmWalletNetwork && isX402EvmChainId(chainId)) return evmWalletNetwork
    if (solanaWallet.isConnected && solanaWallet.cluster === 'mainnet-beta') {
      return X402_SOLANA_MAINNET
    }
    // EVM connected on a non-whitelisted chain (e.g. Sepolia) — fall back to Base.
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
    preferSolanaPayment,
    solanaWallet.cluster,
    solanaWallet.isConnected,
  ])

  const hasEvmSigner = Boolean(
    (isEvmConnected || evmWallet.isConnected || activeWallet.chainType === 'evm') &&
      (walletClient?.account?.address ||
        evmAccountAddress ||
        evmWallet.address ||
        (activeWallet.chainType === 'evm' ? activeWallet.address : ''))
  )
  const hasSvmSigner = Boolean(
    (solanaWallet.isConnected ||
      (activeWallet.isConnected && activeWallet.chainType === 'solana')) &&
      (solanaWallet.address ||
        solanaWallet.publicKey ||
        (activeWallet.chainType === 'solana' ? activeWallet.address : ''))
  )
  const hasSvmSignFn = solanaWalletWalletSignerReady(solanaWallet.signTransaction)
  const evmOnX402Network = hasEvmSigner && isX402EvmChainId(chainId)
  const svmOnX402Network = hasSvmSigner && solanaWallet.cluster === 'mainnet-beta'

  const backtestApiOrigin = BACKTEST_API_ORIGIN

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
            })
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

  const handleQueueBidChange = (id: string, raw: string) => {
    setQueueBidValues((prev) => ({ ...prev, [id]: sanitizeDecimalInput(raw) }))
  }

  const handleQueueBidSubmit = async (id: string, explicitAmount?: string) => {
    const value = (explicitAmount ?? queueBidValues[id] ?? '').trim()
    if (!value) return
    if (!isValidQueueBidAmount(value)) {
      setQueueError(`Bid must be at least ${MIN_QUEUE_BID_USDC} USDC.`)
      return
    }
    if (!paidFetch) {
      setQueueError('Connect wallet to pay bid via x402.')
      return
    }
    const need = Number(value)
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
    } catch {
      setQueueError('Could not read USDC balance on the connected network. Try again.')
      return
    }
    if (have + 1e-9 < need) {
      setQueueError(
        `Your balance: ${formatUsdcDisplay(have)} USDC. Required ${formatUsdcDisplay(need)} USDC`,
      )
      return
    }
    setQueueBidBusy((prev) => ({ ...prev, [id]: true }))
    setQueueError('')
    try {
      const endpoint = `${backtestApiOrigin}/backtest/${id}/bid`
      const response = await paidFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment-Method': 'x402',
          'X-Bid-Amount': value,
          ...(walletNetwork ? { 'X-Wallet-Network': walletNetwork } : {}),
        },
        body: JSON.stringify({ amount_usdc: value }),
      })
      const rawText = await response.text()
      let data: unknown = null
      if (rawText) {
        try {
          data = JSON.parse(rawText) as unknown
        } catch {
          data = rawText
        }
      }
      if (!response.ok) {
        throw new Error(formatBacktestApiError(data, response.status))
      }
      setQueueBidValues((prev) => ({ ...prev, [id]: '' }))
      setQueueBidCustomOpen((prev) => ({ ...prev, [id]: false }))
      // Queue/priority refresh comes from `/queue/stream` after the bid lands.
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to submit bid'
      setQueueError(message)
    } finally {
      setQueueBidBusy((prev) => ({ ...prev, [id]: false }))
    }
  }

  const handleQueueBidOneUsdc = (id: string) => {
    const amount = defaultBidPrice
    setQueueBidValues((prev) => ({ ...prev, [id]: amount }))
    void handleQueueBidSubmit(id, amount)
  }

  const queueFetchInFlightRef = useRef<Promise<void> | null>(null)
  const applyQueueMapped = useCallback((mapped: BacktestQueueItem[], apiIds: Set<string>, silent: boolean) => {
    const scroller = queueScrollerRef.current
    const scrollTop = scroller?.scrollTop ?? 0
    const scrollLeft = scroller?.scrollLeft ?? 0
    setQueueItems((prev) => {
      // Keep only optimistic cards the API has not acknowledged yet.
      // If previous "active" ids already appear as done/failed in the payload,
      // drop them — otherwise finished jobs stuck as Executing forever.
      if (silent && mapped.length === 0) {
        const stillOptimistic = prev.filter(
          (item) => isActiveQueueStatus(item.status) && !apiIds.has(item.id),
        )
        return queueItemsEqual(prev, stillOptimistic) ? prev : stillOptimistic
      }
      return queueItemsEqual(prev, mapped) ? prev : mapped
    })
    if (scroller && (scrollTop > 0 || scrollLeft > 0)) {
      requestAnimationFrame(() => {
        const el = queueScrollerRef.current
        if (!el) return
        el.scrollTop = scrollTop
        el.scrollLeft = scrollLeft
      })
    }
  }, [])

  const loadQueue = useCallback(
    async (signal?: AbortSignal, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent)
      if (queueFetchInFlightRef.current) {
        await queueFetchInFlightRef.current
        return
      }
      if (!silent) {
        setQueueLoading(true)
        setQueueError('')
      }
      const run = (async () => {
        try {
          const params = new URLSearchParams({
            limit: '1000',
            sort_by: 'priority',
            sort_order: 'desc',
          })
          const response = await fetch(`${backtestApiOrigin}/queue?${params.toString()}`, { signal })
          const raw = await response.text()
          const payload = raw ? (JSON.parse(raw) as unknown) : []
          if (!response.ok) {
            throw new Error(`Queue request failed with status ${response.status}`)
          }
          if (!Array.isArray(payload)) {
            throw new Error('Queue response is not an array')
          }
          const mapped = activeQueueFromApiItems(payload)
          const apiIds = new Set(payload.map((item) => String((item as ApiQueueItem).id)))
          if (signal?.aborted) return
          applyQueueMapped(mapped, apiIds, silent)
          if (!silent) setQueueError('')
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return
          if (signal?.aborted) return
          const message = err instanceof Error ? err.message : 'Failed to load queue'
          if (silent) {
            // Keep current cards on background poll failure — avoid empty flash / jump.
            return
          }
          setQueueError(message)
          setQueueItems([])
        } finally {
          if (!silent) setQueueLoading(false)
        }
      })()
      queueFetchInFlightRef.current = run
      try {
        await run
      } finally {
        if (queueFetchInFlightRef.current === run) queueFetchInFlightRef.current = null
      }
    },
    [applyQueueMapped, backtestApiOrigin]
  )

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      setHistoryLoading(true)
      setHistoryError('')
      try {
        const response = await fetch(`${backtestApiOrigin}/stack?limit=200`, { signal })
        const raw = await response.text()
        const payload = raw ? (JSON.parse(raw) as unknown) : []
        if (!response.ok) {
          throw new Error(`History request failed with status ${response.status}`)
        }
        if (!Array.isArray(payload)) {
          throw new Error('History response is not an array')
        }
        const mapped = payload.map((item) => {
          const h = item as ApiHistoryItem
          const periodStart = toDateOnly(h.period_start)
          const periodEnd = toDateOnly(h.period_end)
          const days = daysInclusive(periodStart, periodEnd)
          const spotEnd = Number(h.spot_price_end)
          const baseEndN = Number(h.base_balance_end)
          const quoteEndN = Number(h.quote_balance_end)
          const quoteAsset = String(h.quote_asset || '')
          const baseUsd =
            Number.isFinite(spotEnd) && spotEnd > 0 && Number.isFinite(baseEndN)
              ? baseEndN * spotEnd
              : null
          const quoteUsd = isUsdQuoteAsset(quoteAsset) && Number.isFinite(quoteEndN) ? quoteEndN : null
          return {
            id: String(h.id),
            pair: `${h.base_asset} / ${h.quote_asset}`,
            baseAsset: String(h.base_asset || ''),
            quoteAsset,
            period: `${periodStart} - ${periodEnd}`,
            periodDuration: days === 1 ? '1 day' : `${days} days`,
            riskLabel: formatHistoryRiskLabel(h.risk),
            ...formatHistoryTune(h),
            baseStart: toCompactAmount(h.base_balance_start),
            baseEnd: toCompactAmount(h.base_balance_end),
            baseEndUsd: historyEndUsd(h.base_balance_end, baseUsd),
            quoteStart: toCompactAmount(h.quote_balance_start),
            quoteEnd: toCompactAmount(h.quote_balance_end),
            quoteEndUsd: historyEndUsd(h.quote_balance_end, quoteUsd),
            pnlBase: toCompactAmount(h.pnl_base),
            pnlQuote: toCompactAmount(h.pnl_quote),
            pnlBasePct: pnlPctOfEnd(h.pnl_base, h.base_balance_end),
            pnlQuotePct: pnlPctOfEnd(h.pnl_quote, h.quote_balance_end),
            priorityUsdc: toAmountString(h.priority_usdc ?? 0, 2),
            creatorAddress: h.creator_address,
          } satisfies BacktestHistoryItem
        })
        if (signal?.aborted) return
        setHistoryItems(mapped)
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (signal?.aborted) return
        const message = err instanceof Error ? err.message : 'Failed to load history'
        setHistoryError(message)
        setHistoryItems([])
      } finally {
        setHistoryLoading(false)
      }
    },
    [backtestApiOrigin]
  )

  const loadPriority = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch(`${backtestApiOrigin}/priority`, { signal })
        if (!response.ok) return
        const payload = (await response.json()) as {
          queue_usdc?: string | number
          stack_usdc?: string | number
          total_usdc?: string | number
        }
        if (signal?.aborted) return
        setPriorityTotals({
          queue_usdc: Number(payload.queue_usdc ?? 0) || 0,
          stack_usdc: Number(payload.stack_usdc ?? 0) || 0,
          total_usdc: Number(payload.total_usdc ?? 0) || 0,
        })
      } catch {
        // Keep last known totals when priority endpoint is unavailable.
      }
    },
    [backtestApiOrigin]
  )

  const queueRefreshTimerRef = useRef<number | null>(null)
  const scheduleQueueRefresh = useCallback(
    (opts?: { history?: boolean }) => {
      // Coalesce status-change bursts into one /queue + /priority.
      if (queueRefreshTimerRef.current != null) {
        window.clearTimeout(queueRefreshTimerRef.current)
      }
      const withHistory = Boolean(opts?.history)
      queueRefreshTimerRef.current = window.setTimeout(() => {
        queueRefreshTimerRef.current = null
        void loadQueue(undefined, { silent: true })
        void loadPriority()
        if (withHistory) void loadHistory()
      }, 50)
    },
    [loadHistory, loadPriority, loadQueue],
  )

  useEffect(() => {
    // Slow safety net only — live updates come from `/queue/stream` SSE.
    const id = window.setInterval(() => {
      void loadQueue(undefined, { silent: true })
      void loadPriority()
    }, 30_000)
    return () => window.clearInterval(id)
  }, [loadQueue, loadPriority])

  useEffect(() => {
    return backtestQueueStream.subscribe((payload) => {
      if (payload && typeof payload === 'object') {
        const o = payload as Record<string, unknown>
        // Snapshot already carries the full queue — apply it, do not re-GET /queue.
        if (o.event === 'snapshot' && Array.isArray(o.items)) {
          const mapped = activeQueueFromApiItems(o.items)
          const apiIds = new Set(
            o.items.map((item) => String((item as ApiQueueItem).id ?? '')),
          )
          applyQueueMapped(mapped, apiIds, true)
          setQueueLoading(false)
          setQueueError('')
          void loadPriority()
          return
        }
      }
      scheduleQueueRefresh({ history: true })
    })
  }, [applyQueueMapped, loadPriority, scheduleQueueRefresh])

  useEffect(() => {
    if (queueView !== 'history') return
    void loadHistory()
  }, [loadHistory, queueView])

  useEffect(() => {
    let cancelled = false
    void fetchDefaultBidPriceUsdc().then((price) => {
      if (!cancelled) setDefaultBidPrice(price)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const scrollToSection = () => {
      const section = readBacktestSectionFromHash()
      if (!section) return
      document
        .getElementById(BACKTEST_SECTION_IDS[section])
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    window.addEventListener('hashchange', scrollToSection)
    window.setTimeout(scrollToSection, 80)
    return () => window.removeEventListener('hashchange', scrollToSection)
  }, [])

  useEffect(() => {
    if (queueView !== 'queue') return
    const el = queueScrollerRef.current
    if (!el) return

    const updateColumns = () => {
      const width = el.clientWidth
      // Snake grid: 3 on desktop, 2 on tablet, 1 on narrow.
      if (width >= 780) setQueueColumns(3)
      else if (width >= 420) setQueueColumns(2)
      else setQueueColumns(1)
    }

    updateColumns()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateColumns) : null
    ro?.observe(el)
    window.addEventListener('resize', updateColumns)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', updateColumns)
    }
  }, [queueView])

  const visibleQueue = useMemo(() => {
    const query = queueSearch.trim().toLowerCase()
    if (!query) return queueItems
    return queueItems.filter((item) => {
      const haystack = [
        item.id,
        item.creatorAddress,
        item.base,
        item.quote,
        item.dateFrom,
        item.dateTo,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(query)
    })
  }, [queueItems, queueSearch])
  const visibleHistory = useMemo(() => {
    const query = queueSearch.trim().toLowerCase()
    if (!query) return historyItems
    return historyItems.filter((item) => {
      const haystack = [
        item.id,
        item.creatorAddress,
        item.baseAsset,
        item.quoteAsset,
        item.pair,
        item.period,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(query)
    })
  }, [historyItems, queueSearch])
  const isQueueSearchActive = queueSearch.trim().length > 0
  const queuePriorityRaw = priorityTotals.queue_usdc
  const stackPriorityRaw = priorityTotals.stack_usdc
  const totalPriorityRaw = priorityTotals.total_usdc
  const formatUsdc = (value: number) =>
    Number.isFinite(value)
      ? value.toLocaleString(undefined, {
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        })
      : '0'
  const totalPaymentsUsdc = useMemo(() => formatUsdc(totalPriorityRaw), [totalPriorityRaw])
  const queuePriorityUsdc = useMemo(() => formatUsdc(queuePriorityRaw), [queuePriorityRaw])
  const stackPriorityUsdc = useMemo(() => formatUsdc(stackPriorityRaw), [stackPriorityRaw])
  const queuePriorityPct = useMemo(
    () => (totalPriorityRaw > 0 ? (queuePriorityRaw / totalPriorityRaw) * 100 : 0),
    [queuePriorityRaw, totalPriorityRaw]
  )
  const stackPriorityPct = useMemo(
    () => (totalPriorityRaw > 0 ? (stackPriorityRaw / totalPriorityRaw) * 100 : 0),
    [stackPriorityRaw, totalPriorityRaw]
  )
  const displayQueue = useMemo(
    () => visibleQueue.slice(0, QUEUE_VISIBLE_COUNT),
    [visibleQueue, QUEUE_VISIBLE_COUNT]
  )
  const queueRows = useMemo(
    () => chunkArray(displayQueue, queueColumns),
    [displayQueue, queueColumns]
  )
  const historyCols = queueColumns
  const historyPageCount = Math.max(1, Math.ceil(visibleHistory.length / QUEUE_VISIBLE_COUNT))
  const pagedHistoryItems = useMemo(() => {
    const start = historyPage * QUEUE_VISIBLE_COUNT
    return visibleHistory.slice(start, start + QUEUE_VISIBLE_COUNT)
  }, [visibleHistory, historyPage, QUEUE_VISIBLE_COUNT])
  const historyRangeStart = visibleHistory.length === 0 ? 0 : historyPage * QUEUE_VISIBLE_COUNT + 1
  const historyRangeEnd = Math.min((historyPage + 1) * QUEUE_VISIBLE_COUNT, visibleHistory.length)
  const showHistoryPagination = visibleHistory.length > QUEUE_VISIBLE_COUNT

  useEffect(() => {
    setHistoryPage((page) => Math.min(page, historyPageCount - 1))
  }, [visibleHistory.length, historyPageCount, QUEUE_VISIBLE_COUNT])

  useEffect(() => {
    setHistoryPage(0)
  }, [queueSearch])

  useEffect(() => {
    const wrap = queueSearchWrapRef.current
    if (wrap) {
      if (queueSearchOpen) wrap.removeAttribute('inert')
      else wrap.setAttribute('inert', '')
    }
    if (queueSearchOpen) {
      queueSearchInputRef.current?.focus()
    } else if (queueSearchWasOpenRef.current) {
      queueSearchToggleRef.current?.focus()
    }
    queueSearchWasOpenRef.current = queueSearchOpen
  }, [queueSearchOpen])

  useEffect(() => {
    if (queueView === 'history') setHistoryPage(0)
  }, [queueView])

  const setQueueViewAnimated = useCallback((next: 'queue' | 'history') => {
    setQueueView((prev) => {
      if (prev === next) return prev
      const el = queueWrapRef.current
      if (el) {
        queueWrapAnimFromRef.current = el.getBoundingClientRect().height
        el.style.height = `${queueWrapAnimFromRef.current}px`
        el.style.overflow = 'hidden'
      }
      return next
    })
  }, [])

  useLayoutEffect(() => {
    const el = queueWrapRef.current
    const from = queueWrapAnimFromRef.current
    if (!el || from == null) return
    queueWrapAnimFromRef.current = null

    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    el.style.height = 'auto'
    const to = el.getBoundingClientRect().height

    if (reduceMotion || Math.abs(to - from) < 1) {
      el.style.height = ''
      el.style.overflow = ''
      el.classList.remove('is-height-animating')
      return
    }

    el.style.height = `${from}px`
    void el.offsetHeight
    el.classList.add('is-height-animating')
    el.style.height = `${to}px`

    const onEnd = (event: TransitionEvent) => {
      if (event.target !== el || event.propertyName !== 'height') return
      el.style.height = ''
      el.style.overflow = ''
      el.classList.remove('is-height-animating')
      el.removeEventListener('transitionend', onEnd)
    }
    el.addEventListener('transitionend', onEnd)
    return () => {
      el.removeEventListener('transitionend', onEnd)
    }
  }, [queueView])

  return (
    <div className="backtest-page">
      <div id={BACKTEST_SECTION_IDS.create} className="backtest-create-embed">
        <BacktestCreate />
      </div>
      <div className="backtest-layout">
        <div className="backtest-panel-wrap">
          <section
            className="backtest-main"
            id={BACKTEST_SECTION_IDS.queue}
            aria-label="Backtest results"
          >
          <div
            ref={queueWrapRef}
            className={`backtest-queue-wrap ${queueView === 'history' ? 'is-history' : ''}`}
            role="region"
            aria-label={queueView === 'queue' ? 'Queue' : 'Results'}
          >
            <div
              className="backtest-queue-head"
              style={{ ['--queue-cols' as string]: String(queueColumns) }}
            >
              <div className="backtest-queue-head-start">
                <div className="backtest-queue-view-block">
                  <div className={`backtest-queue-view-row${queueSearchOpen ? ' is-search-open' : ''}`}>
                    <div className="backtest-queue-view-tabs" aria-hidden={queueSearchOpen}>
                      <div className="backtest-queue-view-switch" role="tablist" aria-label="Queue data view">
                        <button
                          type="button"
                          role="tab"
                          tabIndex={queueSearchOpen ? -1 : 0}
                          aria-selected={queueView === 'queue'}
                          className={`backtest-queue-view-btn is-queue ${queueView === 'queue' ? 'is-active' : ''}`}
                          onClick={() => setQueueViewAnimated('queue')}
                        >
                          Queue
                        </button>
                        <button
                          type="button"
                          role="tab"
                          tabIndex={queueSearchOpen ? -1 : 0}
                          aria-selected={queueView === 'history'}
                          className={`backtest-queue-view-btn is-stack ${queueView === 'history' ? 'is-active' : ''}`}
                          onClick={() => setQueueViewAnimated('history')}
                        >
                          Results
                        </button>
                      </div>
                      <button
                        ref={queueSearchToggleRef}
                        type="button"
                        className="backtest-queue-search-toggle"
                        tabIndex={queueSearchOpen ? -1 : 0}
                        onClick={() => setQueueSearchOpen(true)}
                        aria-label={queueView === 'queue' ? 'Search queue' : 'Search results'}
                      >
                        <svg
                          className="backtest-queue-search-icon"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <circle cx="11" cy="11" r="7" />
                          <path d="m20 20-3.5-3.5" />
                        </svg>
                      </button>
                    </div>
                    <div
                      ref={queueSearchWrapRef}
                      className="backtest-queue-search-cluster"
                      aria-hidden={!queueSearchOpen}
                    >
                      <div className="backtest-queue-search-wrap">
                        <input
                          ref={queueSearchInputRef}
                          type="search"
                          className="backtest-queue-search-input"
                          value={queueSearch}
                          tabIndex={queueSearchOpen ? 0 : -1}
                          onChange={(e) => setQueueSearch(e.target.value)}
                          onBlur={() => {
                            if (!queueSearch.trim()) setQueueSearchOpen(false)
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== 'Escape') return
                            e.preventDefault()
                            setQueueSearch('')
                            setQueueSearchOpen(false)
                          }}
                          placeholder="ID / Creator Address"
                          aria-label={queueView === 'queue' ? 'Search in queue' : 'Search in results'}
                        />
                        <svg
                          className="backtest-queue-search-icon backtest-queue-search-glyph"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <circle cx="11" cy="11" r="7" />
                          <path d="m20 20-3.5-3.5" />
                        </svg>
                      </div>
                      <button
                        type="button"
                        className="backtest-queue-search-close"
                        tabIndex={queueSearchOpen ? 0 : -1}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setQueueSearch('')
                          setQueueSearchOpen(false)
                        }}
                        aria-label="Close search"
                      >
                        <svg
                          className="backtest-queue-search-icon"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M18 6 6 18" />
                          <path d="m6 6 12 12" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  <div className="backtest-queue-view-stats" aria-hidden="true">
                    <span className="backtest-queue-view-stat is-queue">
                      <span className="backtest-payments-dot is-queue" />
                      {queuePriorityUsdc} USDC ({queuePriorityPct.toFixed(1)}%)
                    </span>
                    <span className="backtest-queue-view-stat is-stack">
                      <span className="backtest-payments-dot is-stack" />
                      {stackPriorityUsdc} USDC ({stackPriorityPct.toFixed(1)}%)
                    </span>
                  </div>
                </div>
              </div>
              <section
                className="backtest-payments-summary backtest-payments-summary--head"
                id={BACKTEST_SECTION_IDS.priority}
                aria-label="Payments summary"
              >
                <div className="backtest-payments-summary-head">
                  <span className="backtest-payments-summary-title">Total bid</span>
                  <span className="backtest-payments-summary-value">
                    {totalPaymentsUsdc} <BacktestUsdcTickerIcon />
                    USDC
                  </span>
                </div>
                <div className="backtest-payments-infographic">
                  <div className="backtest-payments-bar" aria-hidden="true">
                    <span
                      className="backtest-payments-bar-segment is-queue"
                      style={{ width: `${queuePriorityPct}%` }}
                    />
                    <span
                      className="backtest-payments-bar-segment is-stack"
                      style={{ width: `${stackPriorityPct}%` }}
                    />
                  </div>
                </div>
              </section>
            </div>
            {queueView === 'queue' ? (
              <div
                id="backtest-queue-scroller"
                className="backtest-queue-scroller is-extended"
                ref={queueScrollerRef}
                tabIndex={0}
                aria-label="Scroll horizontally to browse the backtest queue"
              >
                <div
                  className={`backtest-queue-grid-rows ${
                    isQueueSearchActive ? 'is-no-connectors' : ''
                  }`}
                  style={{ ['--queue-cols' as string]: String(queueColumns) }}
                  role="list"
                >
                  {queueRows.map((row, rowIdx) => {
                    const isReverse = rowIdx % 2 === 1
                    const visualRow = row
                    const showConnectors = !isQueueSearchActive
                    return (
                      <div
                        key={`queue-row-${rowIdx}`}
                        className={`backtest-queue-grid-row ${isReverse ? 'is-reverse' : ''} ${
                          rowIdx < queueRows.length - 1 ? 'has-next' : ''
                        }`}
                        role="listitem"
                      >
                        {visualRow.map((item, visualIdx) => {
                          const originalIdx = visibleQueue.findIndex((q) => q.id === item.id)
                          const isPriorityView = !isQueueSearchActive
                          return (
                            <div
                              key={item.id}
                              className={`backtest-queue-item ${
                              showConnectors && visualIdx > 0 ? 'has-connector' : ''
                              } ${
                              !showConnectors && isQueueSearchActive && visualIdx > 0 ? 'has-divider' : ''
                              } ${
                              showConnectors &&
                              visualIdx === visualRow.length - 1 &&
                              rowIdx < queueRows.length - 1
                                  ? 'has-next-link'
                                  : ''
                              }`}
                            >
                              <div
                                className={`backtest-queue-card ${
                                  isPriorityView && originalIdx === 0
                                    ? 'backtest-queue-card--leader'
                                    : isPriorityView && originalIdx === 1
                                      ? 'backtest-queue-card--second'
                                      : ''
                                }`}
                                title={`${item.base} / ${item.quote}, ${item.dateFrom} – ${item.dateTo}, ${item.baseAmount} ${item.base}, ${item.quoteAmount} ${item.quote}, ${item.creatorAddress}`}
                              >
                              <span
                                className={`backtest-queue-index ${
                                  isPriorityView && originalIdx === 1
                                    ? 'is-second-priority'
                                    : isPriorityView && originalIdx === 2
                                      ? 'is-third-priority'
                                      : ''
                                }`.trim()}
                              >
                                #{originalIdx + 1}
                              </span>
                              <span className="backtest-queue-pair" title={item.id}>
                                ID: {shortenCreatorAddress(item.id, 6, 4)}
                              </span>
                              <div className="backtest-queue-grid">
                                <span className="backtest-queue-date-start">
                                  <span className="backtest-queue-date-label">from</span>
                                  {item.dateFrom}
                                </span>
                                <span className="backtest-queue-amt-base">
                                  {item.baseAmount} {item.base}
                                </span>
                                <span className="backtest-queue-date-end">
                                  <span className="backtest-queue-date-label">to</span>
                                  {item.dateTo}
                                </span>
                                <span className="backtest-queue-amt-quote">
                                  {item.quoteAmount} {item.quote}
                                </span>
                                <span className="backtest-queue-period">
                                  <span className="backtest-queue-date-label">period</span>
                                  {item.periodDuration}
                                </span>
                                <span className="backtest-queue-risk">
                                  <span className="backtest-queue-date-label">risk</span>
                                  {item.riskLabel}
                                </span>
                              </div>
                              <div className="backtest-queue-creator">
                                <div className="backtest-queue-creator-top">
                                  <span className="backtest-queue-creator-label">Creator</span>
                                  <span className="backtest-queue-priority-label">BID</span>
                                </div>
                                <div className="backtest-queue-creator-bottom">
                                  <span className="backtest-queue-creator-main">
                                    <span
                                      className="backtest-queue-creator-addr"
                                      title={item.creatorAddress}
                                    >
                                      {shortenCreatorAddress(item.creatorAddress)}
                                    </span>
                                    <button
                                      type="button"
                                      className="backtest-queue-creator-copy"
                                      onClick={() => {
                                        void navigator.clipboard.writeText(item.creatorAddress)
                                      }}
                                      aria-label={`Copy creator address ${item.creatorAddress}`}
                                      title="Copy creator address"
                                    >
                                      ⧉
                                    </button>
                                  </span>
                                  <span className="backtest-queue-priority-value">
                                    {item.usdcPaid} USDC
                                  </span>
                                </div>
                              </div>
                              {item.status === 'processing' ? (
                                <div className="backtest-queue-executing" role="status">
                                  <span className="backtest-queue-executing-dot" aria-hidden />
                                  <span className="backtest-queue-executing-label">Executing…</span>
                                </div>
                              ) : (
                              <div
                                className={`backtest-queue-bid-row ${
                                  queueBidCustomOpen[item.id] ? 'is-custom' : ''
                                }`}
                              >
                                {!queueBidCustomOpen[item.id] ? (
                                  <div className="backtest-queue-bid-default-stack">
                                    <button
                                      type="button"
                                      className="backtest-queue-bid-btn"
                                      onClick={() => handleQueueBidOneUsdc(item.id)}
                                    >
                                      BID {defaultBidPrice} USDC
                                    </button>
                                    <button
                                      type="button"
                                      className="backtest-queue-bid-btn backtest-queue-bid-btn--secondary"
                                      onClick={() =>
                                        setQueueBidCustomOpen((prev) => ({ ...prev, [item.id]: true }))
                                      }
                                    >
                                      BID CUSTOM
                                    </button>
                                  </div>
                                ) : (
                                  <div className="backtest-queue-bid-custom-inline">
                                    <button
                                      type="button"
                                      className="backtest-queue-bid-btn backtest-queue-bid-btn--secondary"
                                      onClick={() =>
                                        setQueueBidCustomOpen((prev) => ({ ...prev, [item.id]: false }))
                                      }
                                    >
                                      BACK
                                    </button>
                                    <div className="backtest-queue-bid-custom-submit-row">
                                      <div className="backtest-queue-bid-input-wrap">
                                        <input
                                          type="text"
                                          inputMode="decimal"
                                          className="backtest-queue-bid-input"
                                          placeholder={`min ${MIN_QUEUE_BID_USDC}`}
                                          value={queueBidValues[item.id] ?? ''}
                                          onChange={(e) => handleQueueBidChange(item.id, e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault()
                                              void handleQueueBidSubmit(item.id)
                                            }
                                          }}
                                          aria-label={`Bid amount for queue item #${originalIdx + 1} (minimum ${MIN_QUEUE_BID_USDC} USDC)`}
                                          aria-invalid={
                                            Boolean((queueBidValues[item.id] ?? '').trim()) &&
                                            !isValidQueueBidAmount(queueBidValues[item.id] ?? '')
                                          }
                                        />
                                        <span className="backtest-queue-bid-suffix">USDC</span>
                                      </div>
                                      <button
                                        type="button"
                                        className="backtest-queue-bid-btn"
                                        onClick={() => void handleQueueBidSubmit(item.id)}
                                        disabled={
                                          !isValidQueueBidAmount(queueBidValues[item.id] ?? '') ||
                                          !!queueBidBusy[item.id]
                                        }
                                      >
                                        {queueBidBusy[item.id] ? 'BIDDING…' : 'BID'}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                              )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <>
              <div
                className="backtest-history-list"
                style={{ ['--history-cols' as string]: String(historyCols) }}
                aria-label="Backtest history PnL list"
              >
                {pagedHistoryItems.map((item, index) => {
                  const col = index % historyCols
                  const isReverseRow = Math.floor(index / historyCols) % 2 === 1
                  const hasConnector = col > 0
                  const hasNextRow = index + historyCols < pagedHistoryItems.length
                  const hasNextLink = isReverseRow
                    ? col === 0 && hasNextRow
                    : col === historyCols - 1 && hasNextRow
                  return (
                  <div
                    key={item.id}
                    className={[
                      'backtest-history-item',
                      hasConnector ? 'has-connector' : '',
                      isReverseRow && hasConnector ? 'is-reverse' : '',
                      hasNextLink ? 'has-next-link' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                  <article className="backtest-history-card">
                    <div className="backtest-history-main">
                      <div className="backtest-history-headline">
                        <div className="backtest-history-id-row">
                          <button
                            type="button"
                            className="backtest-history-id"
                            title={copiedHistoryId === item.id ? 'Copied' : `Copy ${item.id}`}
                            aria-label={
                              copiedHistoryId === item.id
                                ? 'Copied history id'
                                : `Copy history id ${item.id}`
                            }
                            onClick={() => {
                              void navigator.clipboard.writeText(item.id).then(() => {
                                setCopiedHistoryId(item.id)
                                window.setTimeout(() => {
                                  setCopiedHistoryId((cur) => (cur === item.id ? '' : cur))
                                }, 1500)
                              })
                            }}
                          >
                            ID: {shortenCreatorAddress(item.id, 6, 4)}
                          </button>
                        </div>
                        <div className="backtest-history-period-meta">
                          <span className="backtest-history-index">
                            #{historyPage * QUEUE_VISIBLE_COUNT + index + 1}
                          </span>
                        </div>
                        <div className="backtest-history-period-range">
                          {(() => {
                            const [from, to] = item.period.split(' - ')
                            return (
                              <>
                                <span>
                                  <span className="backtest-history-period-label">FROM</span>
                                  <span>{from}</span>
                                </span>
                                <span>
                                  <span className="backtest-history-period-label">TO</span>
                                  <span>{to ?? from}</span>
                                </span>
                                <div className="backtest-history-period-duration">
                                  <span className="backtest-history-period-label">PERIOD</span>
                                  <span>{item.periodDuration}</span>
                                </div>
                              </>
                            )
                          })()}
                        </div>
                        <div className="backtest-history-pair">
                          <span>
                            <span className="backtest-history-period-label">BASE</span>
                            <span className="backtest-history-pair-value">
                            <span className="backtest-history-pair-amount">{item.baseStart}</span>
                            <span className="backtest-history-pair-asset">{item.baseAsset}</span>
                            </span>
                          </span>
                          <span>
                            <span className="backtest-history-period-label">QUOTE</span>
                            <span className="backtest-history-pair-value">
                            <span className="backtest-history-pair-amount">{item.quoteStart}</span>
                            <span className="backtest-history-pair-asset">{item.quoteAsset}</span>
                          </span>
                          </span>
                          <div className="backtest-history-risk">
                            <span className="backtest-history-period-label">RISK</span>
                            <span>{item.riskLabel}</span>
                          </div>
                        </div>
                      </div>
                      <div className="backtest-history-meta">
                        <div className="backtest-history-bidder">
                          <span className="backtest-history-period-label">BIDDER</span>
                        <button
                          type="button"
                          className="backtest-history-creator"
                          title={
                            copiedCreatorKey === item.id
                              ? 'Copied'
                              : `Copy ${item.creatorAddress}`
                          }
                          aria-label={
                            copiedCreatorKey === item.id
                              ? 'Copied creator address'
                              : `Copy creator address ${item.creatorAddress}`
                          }
                          onClick={() => {
                            void navigator.clipboard.writeText(item.creatorAddress).then(() => {
                              setCopiedCreatorKey(item.id)
                              window.setTimeout(() => {
                                setCopiedCreatorKey((cur) => (cur === item.id ? '' : cur))
                              }, 1500)
                            })
                          }}
                        >
                          {copiedCreatorKey === item.id
                            ? 'Copied'
                            : shortenCreatorAddress(item.creatorAddress)}
                        </button>
                        </div>
                        <div className="backtest-history-priority" title="Priority paid">
                          <span className="backtest-history-period-label">BID</span>
                          <span className="backtest-history-priority-value-row">
                          <span className="backtest-history-priority-value">{item.priorityUsdc}</span>
                          <BacktestUsdcTickerIcon size={11} />
                          <span className="backtest-history-priority-unit">USDC</span>
                          </span>
                        </div>
                      </div>
                      <div className="backtest-history-tune" aria-label="Tune parameters">
                        <span className="backtest-history-tune-cell" title="ROI per grind">
                          <span className="backtest-history-period-label">ROI per grind</span>
                          <span>{item.tuneRoi}</span>
                        </span>
                        <span className="backtest-history-tune-cell" title="Loop period">
                          <span className="backtest-history-period-label">Loop period</span>
                          <span>{item.tuneLoop}</span>
                        </span>
                        <span className="backtest-history-tune-cell" title="Max drawdown">
                          <span className="backtest-history-period-label">Max drawdown</span>
                          <span>{item.tuneDrawdown}</span>
                        </span>
                      </div>
                    </div>
                    <div className="backtest-history-stats">
                      <div className="backtest-history-balances" aria-label="Balances end and PnL">
                        <div className="backtest-history-balances-head" aria-hidden="true">
                          <span />
                          <span>End balance</span>
                          <span
                            className="backtest-history-pnl-head"
                            tabIndex={0}
                            aria-label="PnL percent equals PnL divided by absolute end balance times 100, per asset"
                          >
                            PnL
                            <span className="backtest-history-pnl-tip" role="tooltip">
                              <span className="backtest-history-pnl-tip-label">Share of end balance</span>
                              <span className="backtest-history-pnl-tip-formula" aria-hidden="true">
                                <span className="backtest-history-pnl-tip-lhs">PnL%</span>
                                <span className="backtest-history-pnl-tip-eq">=</span>
                                <span className="backtest-history-pnl-tip-frac">
                                  <span className="backtest-history-pnl-tip-num">PnL</span>
                                  <span className="backtest-history-pnl-tip-den">|end balance|</span>
                                </span>
                                <span className="backtest-history-pnl-tip-times">× 100</span>
                              </span>
                              <span className="backtest-history-pnl-tip-note">
                                Per asset · same row as the End balance column
                              </span>
                            </span>
                          </span>
                        </div>
                        <div className="backtest-history-balances-row">
                          <span className="backtest-history-balances-asset">{item.baseAsset}</span>
                          <span
                            className="backtest-history-balances-num backtest-history-end-cell"
                            title={`${item.baseEnd} ${item.baseAsset} · ${item.baseEndUsd}`}
                          >
                            <span className="backtest-history-end-amt">{item.baseEnd}</span>
                            <span className="backtest-history-end-usd">{item.baseEndUsd}</span>
                          </span>
                          <span
                            className={`backtest-history-balances-num backtest-history-pnl-cell ${pnlToneClass(item.pnlBase)}`}
                            title={`${item.pnlBase} (${item.pnlBasePct})`}
                          >
                            <span className="backtest-history-pnl-amt">{item.pnlBase}</span>
                            <span className="backtest-history-pnl-pct">{item.pnlBasePct}</span>
                          </span>
                        </div>
                        <div className="backtest-history-balances-row">
                          <span className="backtest-history-balances-asset">{item.quoteAsset}</span>
                          <span
                            className="backtest-history-balances-num backtest-history-end-cell"
                            title={`${item.quoteEnd} ${item.quoteAsset} · ${item.quoteEndUsd}`}
                          >
                            <span className="backtest-history-end-amt">{item.quoteEnd}</span>
                            <span className="backtest-history-end-usd">{item.quoteEndUsd}</span>
                          </span>
                          <span
                            className={`backtest-history-balances-num backtest-history-pnl-cell ${pnlToneClass(item.pnlQuote)}`}
                            title={`${item.pnlQuote} (${item.pnlQuotePct})`}
                          >
                            <span className="backtest-history-pnl-amt">{item.pnlQuote}</span>
                            <span className="backtest-history-pnl-pct">{item.pnlQuotePct}</span>
                          </span>
                        </div>
                      </div>
                    </div>
                  </article>
                  </div>
                  )
                })}
              </div>
              {showHistoryPagination ? (
                <div
                  className="backtest-history-pagination"
                  role="navigation"
                  aria-label="History pagination"
                >
                  <button
                    type="button"
                    className="backtest-history-pagination-btn"
                    onClick={() => setHistoryPage((page) => Math.max(0, page - 1))}
                    disabled={historyPage === 0}
                    aria-label="Previous history page"
                  >
                    Prev
                  </button>
                  <span className="backtest-history-pagination-status" aria-live="polite">
                    {historyRangeStart}–{historyRangeEnd} of {visibleHistory.length}
                  </span>
                  <button
                    type="button"
                    className="backtest-history-pagination-btn"
                    onClick={() =>
                      setHistoryPage((page) => Math.min(historyPageCount - 1, page + 1))
                    }
                    disabled={historyPage >= historyPageCount - 1}
                    aria-label="Next history page"
                  >
                    Next
                  </button>
                </div>
              ) : null}
              </>
            )}
            {queueView === 'queue' && queueLoading && visibleQueue.length === 0 && (
              <div className="backtest-queue-end-hint">Loading queue…</div>
            )}
            {queueView === 'queue' && !queueLoading && queueError && <div className="backtest-queue-end-hint">{queueError}</div>}
            {queueView === 'queue' && !queueLoading && !queueError && visibleQueue.length === 0 && (
              isQueueSearchActive ? (
                <div className="backtest-queue-end-hint">No matches in queue.</div>
              ) : (
                <div className="backtest-queue-empty" aria-label="Queue is empty">
                  <svg
                    className="backtest-queue-empty-art"
                    viewBox="0 0 420 120"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                  >
                    <path
                      className="backtest-queue-empty-path"
                      d="M48 42 H168 M168 42 H288 M288 42 H372 V84 H288 M288 84 H168 M168 84 H48"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <g className="backtest-queue-empty-card is-a">
                      <rect x="28" y="22" width="88" height="40" rx="8" />
                      <path d="M42 36 H86 M42 48 H74" />
                    </g>
                    <g className="backtest-queue-empty-card is-b">
                      <rect x="148" y="22" width="88" height="40" rx="8" />
                      <path d="M162 36 H206 M162 48 H194" />
                    </g>
                    <g className="backtest-queue-empty-card is-c">
                      <rect x="268" y="22" width="88" height="40" rx="8" />
                      <path d="M282 36 H326 M282 48 H314" />
                    </g>
                    <g className="backtest-queue-empty-card is-d">
                      <rect x="268" y="64" width="88" height="40" rx="8" />
                      <path d="M282 78 H326 M282 90 H314" />
                    </g>
                    <g className="backtest-queue-empty-card is-e">
                      <rect x="148" y="64" width="88" height="40" rx="8" />
                      <path d="M162 78 H206 M162 90 H194" />
                    </g>
                    <g className="backtest-queue-empty-card is-f">
                      <rect x="28" y="64" width="88" height="40" rx="8" />
                      <path d="M42 78 H86 M42 90 H74" />
                    </g>
                  </svg>
                  <div className="backtest-queue-empty-dots" aria-hidden="true">
                    <span className="backtest-queue-empty-dot" />
                    <span className="backtest-queue-empty-dot is-mid" />
                    <span className="backtest-queue-empty-dot is-late" />
                  </div>
                  <p className="backtest-queue-empty-title">Queue is clear</p>
                  <p className="backtest-queue-empty-copy">
                    Create a backtest above — jobs land here in bid order.
                  </p>
                </div>
              )
            )}
            {queueView === 'history' && historyLoading && <div className="backtest-queue-end-hint">Loading history…</div>}
            {queueView === 'history' && !historyLoading && historyError && (
              <div className="backtest-queue-end-hint">{historyError}</div>
            )}
            {queueView === 'history' && !historyLoading && !historyError && historyItems.length === 0 && (
              <div className="backtest-queue-end-hint">History is empty.</div>
            )}
            {queueView === 'history' &&
              !historyLoading &&
              !historyError &&
              historyItems.length > 0 &&
              visibleHistory.length === 0 && (
              <div className="backtest-queue-end-hint">No matches in stack.</div>
            )}
          </div>
          </section>
        </div>
      </div>
    </div>
  )
}

export default BacktestPage

function solanaWalletWalletSignerReady(
  signTransaction: unknown
): signTransaction is (tx: unknown) => Promise<{ serialize: () => Uint8Array }> {
  return typeof signTransaction === 'function'
}
