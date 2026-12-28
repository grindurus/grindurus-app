import { erc20Abi, zeroAddress, type Abi } from 'viem'
import type { GraiEvmConfig } from '../deployments'
import type { GraiAsset } from '../knownMints'
import type { GraiAssetVaultBalances } from '../fetchVaultBalances'
import { depositValue } from '../tokenomics'
import { graiAbi, priceOracleAbi } from './abi'
import { createGraiEvmPublicClient, resolveGraiContractAddress } from './client'
import { GRAI_DECIMALS_EVM, USD_SCALE_EVM } from './constants'
import {
  invalidateEvmGraiPageSnapshot,
  loadEvmGraiPageSnapshot,
  type EvmListedAsset,
  type EvmLiquidationVoteState,
  type EvmVoterEntry,
} from './graiPageSnapshot'
import { isNativeEvmAsset } from './knownAssets'

export type { EvmListedAsset, EvmLiquidationVoteState, EvmVoterEntry }
export { invalidateEvmGraiPageSnapshot }

type MulticallContract = {
  address: `0x${string}`
  abi: Abi
  functionName: string
  args?: readonly unknown[]
}

export async function fetchEvmGraiAssets(config: GraiEvmConfig): Promise<GraiAsset[]> {
  const snapshot = await loadEvmGraiPageSnapshot(config)
  return snapshot.assets
}

async function fetchEvmListedAssets(config: GraiEvmConfig): Promise<EvmListedAsset[]> {
  const snapshot = await loadEvmGraiPageSnapshot(config)
  return snapshot.listedAssets
}

/** First bribeable listed asset, or zero if none configured. */
export async function resolveEvmBribePaymentAsset(
  config: GraiEvmConfig,
): Promise<`0x${string}`> {
  const listed = await fetchEvmListedAssets(config)
  const bribeable = listed.find((asset) => asset.bribeable)
  return bribeable?.address ?? zeroAddress
}

export async function fetchEvmGraiTotalSupply(config: GraiEvmConfig) {
  const snapshot = await loadEvmGraiPageSnapshot(config)
  return snapshot.totalSupply
}

/** Idle GRAI balances + Grinders allocations per listed asset (replaces removed `getVaultsData`). */
export async function fetchEvmGraiVaultBalances(
  config: GraiEvmConfig,
): Promise<Record<string, GraiAssetVaultBalances>> {
  const snapshot = await loadEvmGraiPageSnapshot(config)
  return snapshot.vaultBalances
}

export class GraiLiquidationRequiredError extends Error {
  constructor(message = 'liquidation event should be reached') {
    super(message)
    this.name = 'GraiLiquidationRequiredError'
  }
}

function isLikelyLiquidationClosedRevert(error: unknown): boolean {
  const text =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error ?? '')
  const lower = text.toLowerCase()
  return (
    lower.includes('liquidationclosed') ||
    lower.includes('liquidation closed') ||
    lower.includes('execution reverted') ||
    lower.includes('reverted')
  )
}

/** Basket snapshot from `getRedeemables` — reverts while liquidation is closed. */
export async function fetchEvmGraiRedeemables(
  config: GraiEvmConfig,
): Promise<Record<string, GraiAssetVaultBalances>> {
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)

  let assetOuts: readonly `0x${string}`[]
  let amounts: readonly bigint[]
  try {
    ;[assetOuts, amounts] = await client.readContract({
      address: graiAddress,
      abi: graiAbi,
      functionName: 'getRedeemables',
    })
  } catch (error) {
    if (isLikelyLiquidationClosedRevert(error)) {
      throw new GraiLiquidationRequiredError()
    }
    throw error
  }

  if (assetOuts.length === 0) return {}

  const contracts: MulticallContract[] = []
  for (const assetAddress of assetOuts) {
    if (!isNativeEvmAsset(assetAddress)) {
      contracts.push({
        address: assetAddress,
        abi: erc20Abi,
        functionName: 'decimals',
      })
    }
    contracts.push({
      address: graiAddress,
      abi: priceOracleAbi,
      functionName: 'getPrice',
      args: [assetAddress],
    })
  }

  const results = await client.multicall({ contracts, allowFailure: true })
  let cursor = 0
  const entries: Array<readonly [string, GraiAssetVaultBalances]> = []

  for (let index = 0; index < assetOuts.length; index++) {
    const assetAddress = assetOuts[index]!
    const asset = assetAddress.toLowerCase()
    const amount = amounts[index] ?? 0n
    let decimals = 18
    if (!isNativeEvmAsset(assetAddress)) {
      const decResult = results[cursor++]
      if (decResult?.status === 'success') decimals = Number(decResult.result)
    }
    let seniorUsdRaw = 0n
    const priceResult = results[cursor++]
    if (priceResult?.status === 'success' && Array.isArray(priceResult.result)) {
      const price = priceResult.result[0] as bigint
      const priceDecimals = Number(priceResult.result[1])
      seniorUsdRaw = depositValue(amount, decimals, price, priceDecimals, USD_SCALE_EVM)
    }

    entries.push([
      asset,
      {
        seniorRaw: amount,
        juniorRaw: 0n,
        allocatedRaw: 0n,
        decimals,
        navUsdRaw: seniorUsdRaw,
        seniorUsdRaw,
        juniorUsdRaw: 0n,
        allocatedUsdRaw: 0n,
      },
    ])
  }

  return Object.fromEntries(entries)
}

export type EvmRedeemUnlockTiming = {
  liquidationOpen: boolean
  liquidationAt: number
  liquidationPeriodSec: number
  /** Unix seconds when redeem becomes allowed; null while liquidation is closed. */
  redeemUnlockAt: number | null
}

export async function fetchEvmRedeemUnlockTiming(
  config: GraiEvmConfig,
): Promise<EvmRedeemUnlockTiming> {
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)
  const [liquidationOpen, liquidationAtRaw, protocolConfig] = await client.multicall({
    contracts: [
      { address: graiAddress, abi: graiAbi, functionName: 'liquidation' },
      { address: graiAddress, abi: graiAbi, functionName: 'liquidationAt' },
      { address: graiAddress, abi: graiAbi, functionName: 'config' },
    ],
    allowFailure: false,
  })

  const liquidationAt = Number(liquidationAtRaw)
  // config: dividend, treasury, revenueShare, claimTip, bribePremium, quorum, unlockPenalty, liquidationPeriod, redeemPeriod
  const liquidationPeriodSec = Number((protocolConfig as readonly unknown[])[7])
  const redeemUnlockAt =
    Boolean(liquidationOpen) && liquidationAt > 0 ? liquidationAt + liquidationPeriodSec : null

  return {
    liquidationOpen: Boolean(liquidationOpen),
    liquidationAt,
    liquidationPeriodSec,
    redeemUnlockAt,
  }
}

export async function fetchEvmWalletAssetBalance(
  config: GraiEvmConfig,
  owner: `0x${string}`,
  asset: string,
): Promise<{ raw: bigint; maxRaw: bigint; decimals: number }> {
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)
  const normalizedAsset = asset.toLowerCase()

  if (normalizedAsset === graiAddress.toLowerCase()) {
    const [raw, decimals] = await client.multicall({
      contracts: [
        {
          address: graiAddress,
          abi: graiAbi,
          functionName: 'balanceOf',
          args: [owner],
        },
        { address: graiAddress, abi: graiAbi, functionName: 'decimals' },
      ],
      allowFailure: false,
    })
    const dec = Number(decimals)
    return { raw: raw as bigint, maxRaw: raw as bigint, decimals: dec }
  }

  if (isNativeEvmAsset(normalizedAsset)) {
    const raw = await client.getBalance({ address: owner })
    const gasReserve = 500_000_000_000_000n
    const maxRaw = raw > gasReserve ? raw - gasReserve : 0n
    return { raw, maxRaw, decimals: 18 }
  }

  const assetAddress = normalizedAsset as `0x${string}`
  const [raw, decimals] = await client.multicall({
    contracts: [
      {
        address: assetAddress,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [owner],
      },
      {
        address: assetAddress,
        abi: erc20Abi,
        functionName: 'decimals',
      },
    ],
    allowFailure: false,
  })
  const dec = Number(decimals)
  return { raw: raw as bigint, maxRaw: raw as bigint, decimals: dec }
}

export async function fetchEvmLiquidationVoteState(
  config: GraiEvmConfig,
  owner: `0x${string}` | null,
): Promise<EvmLiquidationVoteState> {
  const snapshot = await loadEvmGraiPageSnapshot(config, owner)
  return snapshot.voteState
}

export type EvmLockerEntry = {
  address: string
  lockedGrai: bigint
}

/** Active GRAI lockers (`getEscrows(false, …)`) with non-zero escrow. */
export async function fetchEvmLockers(config: GraiEvmConfig): Promise<EvmLockerEntry[]> {
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)
  const escrows = await client.readContract({
    address: graiAddress,
    abi: graiAbi,
    functionName: 'getEscrows',
    args: [false, 0n, 2n ** 256n - 1n],
  })
  return escrows
    .filter((escrow) => escrow.locked > 0n && escrow.account !== zeroAddress)
    .map((escrow) => ({
      address: escrow.account,
      lockedGrai: escrow.locked,
    }))
}

export async function previewEvmBribe(
  config: GraiEvmConfig,
  voter: `0x${string}`,
  graiAmount: bigint,
  asset?: `0x${string}`,
): Promise<{ bribeAmount: bigint; premium: bigint; discount: bigint }> {
  if (graiAmount <= 0n) return { bribeAmount: 0n, premium: 0n, discount: 0n }
  const client = createGraiEvmPublicClient(config)
  const graiAddress = resolveGraiContractAddress(config)
  const paymentAsset = asset ?? (await resolveEvmBribePaymentAsset(config))
  if (paymentAsset === zeroAddress) {
    throw new Error('No bribeable asset configured on GRAI')
  }
  const [bribeAmount, premium, discount] = await client.readContract({
    address: graiAddress,
    abi: graiAbi,
    functionName: 'previewBribe',
    args: [paymentAsset, voter, graiAmount],
  })
  return { bribeAmount, premium, discount }
}

export { GRAI_DECIMALS_EVM }
