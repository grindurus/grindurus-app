import { getAddress, type Address, type Hex } from 'viem'
import { buildCowAppData } from './appData'
import {
  COW_ETH_FLOW_ADDRESS,
  COW_QUOTE_OWNER_PLACEHOLDER,
  cowApiBase,
  cowWrappedNativeAddress,
  isCowNativeSell,
  toCowTokenAddress,
} from './config'

export type CowQuoteKind = 'fast' | 'verified'

export type CowQuoteResponse = {
  quote: {
    sellToken: string
    buyToken: string
    receiver: string
    sellAmount: string
    buyAmount: string
    validTo: number
    appData: string
    feeAmount: string
    kind: string
    partiallyFillable: boolean
    sellTokenBalance: string
    buyTokenBalance: string
  }
  from: string
  expiration: string
  id: number | null
  verified: boolean
}

export type CowOrderStatus = 'open' | 'fulfilled' | 'cancelled' | 'expired' | 'presignaturePending' | string

export class CowApiError extends Error {
  readonly status: number
  readonly errorType: string | null

  constructor(message: string, status: number, errorType: string | null) {
    super(message)
    this.name = 'CowApiError'
    this.status = status
    this.errorType = errorType
  }
}

function requireApiBase(chainId: number): string {
  const base = cowApiBase(chainId)
  if (!base) throw new CowApiError(`CoW Swap is unavailable on chain ${chainId}`, 0, 'UnsupportedChain')
  return base
}

export function formatCowError(error: unknown): string {
  if (error instanceof CowApiError) return error.message
  if (error instanceof Error) {
    if (/user rejected|denied|rejected the request/i.test(error.message)) {
      return 'Wallet request was cancelled'
    }
    return error.message
  }
  return 'CoW Swap request failed'
}

async function readCowFailure(response: Response): Promise<CowApiError> {
  const text = await response.text()
  let errorType: string | null = null
  let description = text.trim()
  try {
    const body = JSON.parse(text) as { errorType?: string; description?: string; error?: string }
    errorType = body.errorType ?? null
    description = body.description?.trim() || body.error?.trim() || body.errorType || description
  } catch {
    /* plain-text error */
  }

  if (errorType === 'NoLiquidity') {
    return new CowApiError('No CoW route for this pair', response.status, errorType)
  }
  if (response.status === 429) {
    return new CowApiError(
      description || 'CoW quote limit reached. Try again in a moment.',
      response.status,
      errorType ?? 'RateLimited',
    )
  }
  return new CowApiError(description || `CoW request failed (${response.status})`, response.status, errorType)
}

async function cowFetch(chainId: number, path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${requireApiBase(chainId)}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) throw await readCowFailure(response)
  return response
}

export async function fetchCowSellQuote(params: {
  chainId: number
  sellToken: string
  buyToken: string
  sellAmountBeforeFee: bigint
  owner?: string | null
  slippageBips: number
  priceQuality: CowQuoteKind
  signal?: AbortSignal
}): Promise<{ response: CowQuoteResponse; appData: string; appDataHash: Hex }> {
  const nativeSell = isCowNativeSell(params.sellToken)
  const wrappedNative = nativeSell ? cowWrappedNativeAddress(params.chainId) : null
  if (nativeSell && !wrappedNative) {
    throw new CowApiError('CoW EthFlow is unavailable on this network', 0, 'UnsupportedChain')
  }
  const owner = params.owner ? getAddress(params.owner) : COW_QUOTE_OWNER_PLACEHOLDER
  const receiver = owner
  const from = nativeSell ? COW_ETH_FLOW_ADDRESS : owner
  const { document, hash } = buildCowAppData(params.slippageBips)

  const response = await cowFetch(params.chainId, '/api/v1/quote', {
    method: 'POST',
    signal: params.signal,
    body: JSON.stringify({
      sellToken: wrappedNative ?? toCowTokenAddress(params.sellToken),
      buyToken: toCowTokenAddress(params.buyToken),
      from,
      receiver,
      kind: 'sell',
      sellAmountBeforeFee: params.sellAmountBeforeFee.toString(),
      validFor: 1200,
      priceQuality: params.priceQuality,
      signingScheme: nativeSell ? 'eip1271' : 'eip712',
      appData: document,
      appDataHash: hash,
    }),
  })

  const body = (await response.json()) as CowQuoteResponse
  const quotedBuy = BigInt(body.quote.buyAmount)
  const quotedSell = BigInt(body.quote.sellAmount)
  const quotedFee = BigInt(body.quote.feeAmount)
  if (quotedBuy <= 0n || quotedSell + quotedFee !== params.sellAmountBeforeFee) {
    throw new CowApiError('CoW returned an invalid quote', response.status, 'InvalidQuote')
  }
  const quotedAppData = body.quote.appData?.trim() ?? ''
  const quotedAppDataMatches =
    !quotedAppData ||
    quotedAppData.toLowerCase() === hash.toLowerCase() ||
    quotedAppData === document
  if (!quotedAppDataMatches) {
    throw new CowApiError('CoW quote appData mismatch', response.status, 'AppDataMismatch')
  }

  return { response: body, appData: document, appDataHash: hash }
}

export async function submitCowOrder(params: {
  chainId: number
  order: Record<string, unknown>
}): Promise<string> {
  const response = await cowFetch(params.chainId, '/api/v1/orders', {
    method: 'POST',
    body: JSON.stringify(params.order),
  })
  const uid = (await response.json()) as string
  if (typeof uid !== 'string' || !uid.startsWith('0x')) {
    throw new CowApiError('CoW order submission returned no UID', response.status, 'InvalidUid')
  }
  return uid
}

export async function registerCowAppData(chainId: number, fullAppData: string): Promise<string> {
  const response = await cowFetch(chainId, '/api/v1/app_data', {
    method: 'PUT',
    body: JSON.stringify({ fullAppData }),
  })
  const hash = (await response.json()) as string
  if (typeof hash !== 'string' || !hash.startsWith('0x')) {
    throw new CowApiError('CoW appData registration returned no hash', response.status, 'InvalidAppData')
  }
  return hash
}

export async function fetchCowOrder(
  chainId: number,
  orderUid: string,
): Promise<{ status: CowOrderStatus; executedBuyAmount: string; executedSellAmount: string }> {
  try {
    return await readCowOrder(chainId, orderUid)
  } catch (error) {
    if (error instanceof CowApiError && error.status === 404) {
      return { status: 'open', executedBuyAmount: '0', executedSellAmount: '0' }
    }
    throw error
  }
}

async function readCowOrder(
  chainId: number,
  orderUid: string,
): Promise<{ status: CowOrderStatus; executedBuyAmount: string; executedSellAmount: string }> {
  const response = await cowFetch(chainId, `/api/v1/orders/${orderUid}`)
  const body = (await response.json()) as {
    status?: CowOrderStatus
    executedBuyAmount?: string
    executedSellAmount?: string
  }
  return {
    status: body.status ?? 'open',
    executedBuyAmount: body.executedBuyAmount ?? '0',
    executedSellAmount: body.executedSellAmount ?? '0',
  }
}

export function cowQuoteTokens(quote: CowQuoteResponse): { sellToken: Address; buyToken: Address; receiver: Address } {
  return {
    sellToken: getAddress(quote.quote.sellToken),
    buyToken: getAddress(quote.quote.buyToken),
    receiver: getAddress(quote.quote.receiver),
  }
}
