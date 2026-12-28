import { erc20Abi, multicall3Abi, zeroAddress, type Abi } from 'viem'
import { GRAI_EVM_PREFETCH } from '../../contracts'
import type { GraiEvmConfig } from '../deployments'
import type { GraiAsset } from '../knownMints'
import { formatTokenBalance } from '../onchain'
import type { GraiAssetVaultBalances } from '../fetchVaultBalances'
import { depositValue } from '../tokenomics'
import { graiAbi, grindersAbi, priceOracleAbi } from './abi'
import { createGraiEvmPublicClient, resolveGraiContractAddress } from './client'
import { GRAI_DECIMALS_EVM, USD_SCALE_EVM } from './constants'
import {
  isNativeEvmAsset,
  knownEvmAssetDecimals,
  resolveEvmGraiAsset,
} from './knownAssets'

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as const
const SNAPSHOT_TTL_MS = 2_000
const PREFETCH_STORAGE_PREFIX = 'grai-evm-prefetch:'

type MulticallContract = {
  address: `0x${string}`
  abi: Abi
  functionName: string
  args?: readonly unknown[]
}

type MulticallResult = {
  status: 'success' | 'failure'
  result?: unknown
}

export type EvmListedAsset = {
  address: `0x${string}`
  symbol: string
  icon: string
  decimals: number
  bribeable: boolean
}

export type EvmVoterEntry = {
  address: `0x${string}`
  escrowGrai: bigint
}

export type EvmLiquidationVoteState = {
  graiDecimals: number
  walletGrai: bigint
  votedGrai: bigint
  lockedGrai: bigint
  totalVoted: bigint
  totalSupply: bigint
  totalValue: bigint
  hasQuorum: boolean
  grinding: boolean
  liquidationOpen: boolean
  settlementAsset: `0x${string}`
  settlementDecimals: number
  settlementSymbol: string
  bribePremiumBps: number
  liquidationQuorumBps: number
  voters: `0x${string}`[]
  voterEntries: EvmVoterEntry[]
  listedAssets: EvmListedAsset[]
}

export type EvmGraiTotalSupply = {
  raw: bigint
  decimals: number
  label: string
}

export type EvmGraiPageSnapshot = {
  assets: GraiAsset[]
  listedAssets: EvmListedAsset[]
  vaultBalances: Record<string, GraiAssetVaultBalances>
  totalSupply: EvmGraiTotalSupply
  voteState: EvmLiquidationVoteState
}

type PrefetchHint = {
  grinders: `0x${string}`
  assets: `0x${string}`[]
}

type CachedSnapshot = {
  expires: number
  owner: string
  value: EvmGraiPageSnapshot
}

const snapshotCache = new Map<string, CachedSnapshot>()
const snapshotInflight = new Map<string, Promise<EvmGraiPageSnapshot>>()

const EMPTY_ESCROW = [
  '0x0000000000000000000000000000000000000000',
  0,
  0n,
  0n,
  0,
  0,
] as const

function cacheKey(config: GraiEvmConfig, owner: `0x${string}` | null): string {
  return `${config.chainId}:${resolveGraiContractAddress(config).toLowerCase()}:${owner?.toLowerCase() ?? ''}`
}

function readStoredPrefetch(chainId: number): PrefetchHint | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(`${PREFETCH_STORAGE_PREFIX}${chainId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { grinders?: string; assets?: string[] }
    if (!parsed.grinders || !Array.isArray(parsed.assets) || parsed.assets.length === 0) return null
    return {
      grinders: parsed.grinders as `0x${string}`,
      assets: parsed.assets as `0x${string}`[],
    }
  } catch {
    return null
  }
}

function writeStoredPrefetch(chainId: number, hint: PrefetchHint): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(`${PREFETCH_STORAGE_PREFIX}${chainId}`, JSON.stringify(hint))
  } catch {
    /* ignore quota / private mode */
  }
}

function resolvePrefetch(chainId: number): PrefetchHint | null {
  const stored = readStoredPrefetch(chainId)
  if (stored) return stored
  const seeded = GRAI_EVM_PREFETCH[chainId]
  if (!seeded) return null
  return {
    grinders: seeded.grinders,
    assets: [...seeded.assets],
  }
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function sameAssetSet(live: readonly string[], hinted: readonly string[]): boolean {
  if (live.length !== hinted.length) return false
  const hintedSet = new Set(hinted.map((item) => item.toLowerCase()))
  return live.every((item) => hintedSet.has(item.toLowerCase()))
}

function success<T>(result: MulticallResult | undefined): T | null {
  if (!result || result.status !== 'success') return null
  return result.result as T
}

function requireOk<T>(result: MulticallResult | undefined, label: string): T {
  const value = success<T>(result)
  if (value == null) throw new Error(`GRAI ${label} read failed`)
  return value
}

function pushAssetReads(
  contracts: MulticallContract[],
  graiAddress: `0x${string}`,
  grinders: `0x${string}` | null,
  asset: `0x${string}`,
): void {
  if (!isNativeEvmAsset(asset)) {
    contracts.push({ address: asset, abi: erc20Abi, functionName: 'decimals' })
    contracts.push({
      address: asset,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [graiAddress],
    })
  } else {
    contracts.push({
      address: MULTICALL3,
      abi: multicall3Abi,
      functionName: 'getEthBalance',
      args: [graiAddress],
    })
  }
  contracts.push({
    address: graiAddress,
    abi: graiAbi,
    functionName: 'assets',
    args: [asset],
  })
  contracts.push({
    address: graiAddress,
    abi: priceOracleAbi,
    functionName: 'getPrice',
    args: [asset],
  })
  if (grinders && grinders !== zeroAddress) {
    contracts.push({
      address: grinders,
      abi: grindersAbi,
      functionName: 'balance',
      args: [asset],
    })
  }
}

function decodeListedAndVault(
  assets: readonly `0x${string}`[],
  grinders: `0x${string}` | null,
  results: readonly MulticallResult[],
  start: number,
): {
  listedAssets: EvmListedAsset[]
  vaultBalances: Record<string, GraiAssetVaultBalances>
  next: number
} {
  const hasGrinders = Boolean(grinders && grinders !== zeroAddress)
  let cursor = start
  const listedAssets: EvmListedAsset[] = []
  const vaultEntries: Array<readonly [string, GraiAssetVaultBalances]> = []

  for (const assetAddress of assets) {
    const meta = resolveEvmGraiAsset(assetAddress)
    let decimals = knownEvmAssetDecimals(assetAddress) ?? 18
    let seniorBalance = 0n

    if (isNativeEvmAsset(assetAddress)) {
      const eth = success<bigint>(results[cursor++])
      if (eth != null) seniorBalance = eth
    } else {
      const dec = success<number | bigint>(results[cursor++])
      const bal = success<bigint>(results[cursor++])
      if (dec != null) decimals = Number(dec)
      if (bal != null) seniorBalance = bal
    }

    const cfg = success<readonly unknown[]>(results[cursor++])
    const bribeable = Array.isArray(cfg) ? Boolean(cfg[2]) : false
    const priceResult = success<readonly unknown[]>(results[cursor++])
    let allocatedRaw = 0n
    if (hasGrinders) {
      const alloc = success<bigint>(results[cursor++])
      if (alloc != null) allocatedRaw = alloc
    }

    let seniorUsdRaw = 0n
    let allocatedUsdRaw = 0n
    if (Array.isArray(priceResult)) {
      const price = priceResult[0] as bigint
      const priceDecimals = Number(priceResult[1])
      seniorUsdRaw = depositValue(seniorBalance, decimals, price, priceDecimals, USD_SCALE_EVM)
      allocatedUsdRaw = depositValue(allocatedRaw, decimals, price, priceDecimals, USD_SCALE_EVM)
    }

    listedAssets.push({
      address: assetAddress,
      symbol: meta.symbol,
      icon: meta.icon.src,
      decimals,
      bribeable,
    })
    vaultEntries.push([
      assetAddress.toLowerCase(),
      {
        seniorRaw: seniorBalance,
        juniorRaw: 0n,
        allocatedRaw,
        decimals,
        navUsdRaw: seniorUsdRaw + allocatedUsdRaw,
        seniorUsdRaw,
        juniorUsdRaw: 0n,
        allocatedUsdRaw,
      },
    ])
  }

  return {
    listedAssets,
    vaultBalances: Object.fromEntries(vaultEntries),
    next: cursor,
  }
}

async function readSnapshot(
  config: GraiEvmConfig,
  owner: `0x${string}` | null,
): Promise<EvmGraiPageSnapshot> {
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)
  const prefetch = resolvePrefetch(config.chainId)

  const contracts: MulticallContract[] = [
    { address: graiAddress, abi: graiAbi, functionName: 'decimals' },
    { address: graiAddress, abi: graiAbi, functionName: 'totalVoted' },
    { address: graiAddress, abi: graiAbi, functionName: 'totalSupply' },
    { address: graiAddress, abi: graiAbi, functionName: 'totalValue' },
    { address: graiAddress, abi: graiAbi, functionName: 'hasQuorum' },
    { address: graiAddress, abi: graiAbi, functionName: 'liquidation' },
    { address: graiAddress, abi: graiAbi, functionName: 'config' },
    {
      address: graiAddress,
      abi: graiAbi,
      functionName: 'getEscrows',
      args: [true, 0n, 2n ** 256n - 1n],
    },
    { address: graiAddress, abi: graiAbi, functionName: 'getAssets' },
    { address: graiAddress, abi: graiAbi, functionName: 'grinders' },
  ]
  if (owner) {
    contracts.push(
      { address: graiAddress, abi: graiAbi, functionName: 'balanceOf', args: [owner] },
      { address: graiAddress, abi: graiAbi, functionName: 'escrows', args: [owner] },
    )
  }

  const hintedGrinders =
    prefetch?.grinders && prefetch.grinders !== zeroAddress ? prefetch.grinders : null
  if (hintedGrinders) {
    contracts.push({
      address: hintedGrinders,
      abi: grindersAbi,
      functionName: 'grinding',
    })
  }
  const hintedAssets = prefetch?.assets ?? []
  for (const asset of hintedAssets) {
    pushAssetReads(contracts, graiAddress, hintedGrinders, asset)
  }

  const round1 = (await client.multicall({
    contracts,
    allowFailure: true,
  })) as MulticallResult[]

  const graiDecimalsRaw = requireOk<bigint>(round1[0], 'decimals')
  const totalVoted = requireOk<bigint>(round1[1], 'totalVoted')
  const totalSupplyRaw = requireOk<bigint>(round1[2], 'totalSupply')
  const totalValue = requireOk<bigint>(round1[3], 'totalValue')
  const hasQuorum = requireOk<boolean>(round1[4], 'hasQuorum')
  const liquidationOpen = requireOk<boolean>(round1[5], 'liquidation')
  const protocolConfig = requireOk<readonly unknown[]>(round1[6], 'config')
  const voterEscrows = requireOk<
    readonly { account: `0x${string}`; voted: bigint; locked: bigint }[]
  >(round1[7], 'getEscrows')
  const liveAssets = requireOk<readonly `0x${string}`[]>(round1[8], 'getAssets')
  const liveGrinders = requireOk<`0x${string}`>(round1[9], 'grinders')
  const ownerOffset = owner ? 2 : 0
  const walletGrai = owner ? (success<bigint>(round1[10]) ?? 0n) : 0n
  const escrowEntry = owner
    ? ((success<typeof EMPTY_ESCROW>(round1[11]) ?? EMPTY_ESCROW) as typeof EMPTY_ESCROW)
    : EMPTY_ESCROW

  const hintedMatches =
    Boolean(prefetch) &&
    sameAssetSet(liveAssets, hintedAssets) &&
    hintedGrinders != null &&
    sameAddress(liveGrinders, hintedGrinders)

  let grinding = true
  let listedAssets: EvmListedAsset[] = []
  let vaultBalances: Record<string, GraiAssetVaultBalances> = {}

  if (hintedMatches) {
    let cursor = 10 + ownerOffset
    if (hintedGrinders) {
      const grindingResult = success<boolean>(round1[cursor++])
      if (grindingResult != null) grinding = grindingResult
    }
    const decoded = decodeListedAndVault(
      hintedAssets,
      liveGrinders,
      round1,
      cursor,
    )
    const listedByAsset = new Map(
      decoded.listedAssets.map((asset) => [asset.address.toLowerCase(), asset]),
    )
    listedAssets = liveAssets.map((address) => {
      const listed = listedByAsset.get(address.toLowerCase())
      if (listed) return { ...listed, address }
      const meta = resolveEvmGraiAsset(address)
      return {
        address,
        symbol: meta.symbol,
        icon: meta.icon.src,
        decimals: knownEvmAssetDecimals(address) ?? 18,
        bribeable: false,
      }
    })
    vaultBalances = decoded.vaultBalances
  } else {
    const followUp: MulticallContract[] = []
    const hasGrinders = Boolean(liveGrinders && liveGrinders !== zeroAddress)
    if (hasGrinders) {
      followUp.push({
        address: liveGrinders,
        abi: grindersAbi,
        functionName: 'grinding',
      })
    }
    for (const asset of liveAssets) {
      pushAssetReads(followUp, graiAddress, hasGrinders ? liveGrinders : null, asset)
    }
    const round2 =
      followUp.length > 0
        ? ((await client.multicall({
            contracts: followUp,
            allowFailure: true,
          })) as MulticallResult[])
        : []
    let cursor = 0
    if (hasGrinders) {
      const grindingResult = success<boolean>(round2[cursor++])
      if (grindingResult != null) grinding = grindingResult
    }
    const decoded = decodeListedAndVault(
      liveAssets,
      hasGrinders ? liveGrinders : null,
      round2,
      cursor,
    )
    listedAssets = decoded.listedAssets
    vaultBalances = decoded.vaultBalances
  }

  writeStoredPrefetch(config.chainId, {
    grinders: liveGrinders,
    assets: [...liveAssets],
  })

  const graiDecimals = Number(graiDecimalsRaw)
  const assets = liveAssets.map((address) => resolveEvmGraiAsset(address))
  const bribePayment = listedAssets.find((asset) => asset.bribeable)?.address ?? zeroAddress
  const settlementDecimals =
    bribePayment === zeroAddress
      ? 18
      : (listedAssets.find((asset) => sameAddress(asset.address, bribePayment))?.decimals ?? 18)
  const settlementMeta = resolveEvmGraiAsset(bribePayment)

  return {
    assets,
    listedAssets,
    vaultBalances,
    totalSupply: {
      raw: totalSupplyRaw,
      decimals: graiDecimals || GRAI_DECIMALS_EVM,
      label: formatTokenBalance(totalSupplyRaw, graiDecimals || GRAI_DECIMALS_EVM, 4),
    },
    voteState: {
      graiDecimals,
      walletGrai,
      lockedGrai: escrowEntry[2],
      votedGrai: escrowEntry[3],
      totalVoted,
      totalSupply: totalSupplyRaw,
      totalValue,
      hasQuorum,
      grinding,
      liquidationOpen: Boolean(liquidationOpen),
      settlementAsset: bribePayment,
      settlementDecimals,
      settlementSymbol: settlementMeta.symbol,
      bribePremiumBps: Number(protocolConfig[4]),
      liquidationQuorumBps: Number(protocolConfig[5]),
      voters: voterEscrows.map((escrow) => escrow.account),
      voterEntries: voterEscrows.map((escrow) => ({
        address: escrow.account,
        escrowGrai: escrow.voted,
      })),
      listedAssets,
    },
  }
}

export function invalidateEvmGraiPageSnapshot(config?: GraiEvmConfig): void {
  if (!config) {
    snapshotCache.clear()
    return
  }
  const prefix = `${config.chainId}:${resolveGraiContractAddress(config).toLowerCase()}:`
  for (const key of snapshotCache.keys()) {
    if (key.startsWith(prefix)) snapshotCache.delete(key)
  }
}

export async function loadEvmGraiPageSnapshot(
  config: GraiEvmConfig,
  owner: `0x${string}` | null = null,
  options?: { force?: boolean },
): Promise<EvmGraiPageSnapshot> {
  const key = cacheKey(config, owner)
  if (!options?.force) {
    const cached = snapshotCache.get(key)
    if (cached && cached.expires > Date.now()) return cached.value
  }
  const inflight = snapshotInflight.get(key)
  if (inflight) return inflight

  const pending = readSnapshot(config, owner)
    .then((value) => {
      snapshotCache.set(key, {
        expires: Date.now() + SNAPSHOT_TTL_MS,
        owner: owner?.toLowerCase() ?? '',
        value,
      })
      return value
    })
    .finally(() => {
      if (snapshotInflight.get(key) === pending) snapshotInflight.delete(key)
    })

  snapshotInflight.set(key, pending)
  return pending
}
