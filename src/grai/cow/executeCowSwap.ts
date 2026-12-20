import {
  getAccount,
  getBalance,
  readContract,
  signTypedData,
  waitForTransactionReceipt,
  writeContract,
} from '@wagmi/core'
import { erc20Abi, getAddress, maxUint256 } from 'viem'
import { wagmiConfig } from '../../wallets/evmConfig'
import { NATIVE_EVM_ASSET } from '../evm/constants'
import { isNativeEvmAsset } from '../evm/knownAssets'
import { parseTokenAmount } from '../onchain'
import {
  fetchCowOrder,
  fetchCowSellQuote,
  formatCowError,
  registerCowAppData,
  submitCowOrder,
} from './client'
import {
  COW_ETH_FLOW_ABI,
  COW_ETH_FLOW_ADDRESS,
  COW_ORDER_TYPES,
  COW_VAULT_RELAYER_ADDRESS,
  cowEip712Domain,
  cowExplorerOrderUrl,
  isCowChainSupported,
  isCowNativeSell,
} from './config'
import { buildCowEthFlowOrder, cowEthFlowOrderUid } from './ethFlow'
import { applySellSlippage, buildCowSellOrder, cowOrderTypedMessage, slippagePercentToBips } from './order'

type WagmiChainId = (typeof wagmiConfig)['chains'][number]['id']

export type ExecuteCowSwapParams = {
  chainId: number
  sellToken: string
  buyToken: string
  sellAmountInput: string
  sellDecimals: number
  slippagePct: string
  onStatus?: (message: string) => void
}

export type ExecuteCowSwapResult = {
  orderUid: string
  explorerUrl: string | null
  status: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function parseCowSellAmount(input: string, decimals: number): bigint {
  try {
    return parseTokenAmount(input, decimals)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Enter an amount to swap'
    if (message.includes('mint')) throw new Error('Enter an amount to swap')
    throw error instanceof Error ? error : new Error(message)
  }
}

async function ensureSellAllowance(params: {
  owner: `0x${string}`
  chainId: WagmiChainId
  token: `0x${string}`
  required: bigint
  onStatus?: (message: string) => void
}): Promise<void> {
  const allowance = await readContract(wagmiConfig, {
    address: params.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [params.owner, COW_VAULT_RELAYER_ADDRESS],
    chainId: params.chainId,
  })
  if (allowance >= params.required) return

  params.onStatus?.('Approve the sell token for CoW…')
  const hash = await writeContract(wagmiConfig, {
    address: params.token,
    abi: erc20Abi,
    functionName: 'approve',
    args: [COW_VAULT_RELAYER_ADDRESS, maxUint256],
    chainId: params.chainId,
  })
  await waitForTransactionReceipt(wagmiConfig, { hash, chainId: params.chainId })
}

async function waitForCowOrder(chainId: number, orderUid: string, onStatus?: (message: string) => void): Promise<string> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const order = await fetchCowOrder(chainId, orderUid)
    if (order.status === 'fulfilled') return order.status
    if (order.status === 'cancelled' || order.status === 'expired') {
      throw new Error(`CoW order ${order.status}`)
    }
    onStatus?.('Waiting for CoW solvers…')
    await sleep(3000)
  }
  return 'open'
}

export async function executeCowSwap(params: ExecuteCowSwapParams): Promise<ExecuteCowSwapResult> {
  if (!isCowChainSupported(params.chainId)) {
    throw new Error('CoW Swap is unavailable on this network')
  }

  const account = getAccount(wagmiConfig)
  if (!account.address) throw new Error('Connect an EVM wallet to swap')
  if ((account.chainId ?? params.chainId) !== params.chainId) {
    throw new Error('Switch the wallet to the GRAI network')
  }

  const owner = getAddress(account.address)
  const chainId = params.chainId as WagmiChainId
  const slippageBips = slippagePercentToBips(params.slippagePct)
  const sellAmount = parseCowSellAmount(params.sellAmountInput, params.sellDecimals)

  if (isCowNativeSell(params.sellToken)) {
    return executeCowNativeSell({
      chainId,
      owner,
      buyToken: params.buyToken,
      sellAmount,
      slippageBips,
      onStatus: params.onStatus,
    })
  }

  if (!isNativeEvmAsset(params.sellToken)) {
    const balance = await readContract(wagmiConfig, {
      address: getAddress(params.sellToken),
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [owner],
      chainId,
    })
    if (balance < sellAmount) throw new Error('Insufficient sell balance')
    await ensureSellAllowance({
      owner,
      chainId,
      token: getAddress(params.sellToken),
      required: sellAmount,
      onStatus: params.onStatus,
    })
  }

  params.onStatus?.('Requesting a verified CoW quote…')
  const quote = await fetchCowSellQuote({
    chainId: params.chainId,
    sellToken: params.sellToken,
    buyToken: params.buyToken,
    sellAmountBeforeFee: sellAmount,
    owner,
    slippageBips,
    priceQuality: 'verified',
  })
  if (quote.response.verified !== true) {
    throw new Error('CoW could not verify this quote')
  }

  const expirationMs = Date.parse(quote.response.expiration)
  if (Number.isFinite(expirationMs) && Date.now() >= expirationMs) {
    throw new Error('CoW quote expired. Try again.')
  }

  const order = buildCowSellOrder({
    quote: quote.response,
    appDataHash: quote.appDataHash,
    owner,
    slippageBips,
  })

  params.onStatus?.('Sign the CoW order…')
  const signature = await signTypedData(wagmiConfig, {
    account: owner,
    domain: cowEip712Domain(params.chainId),
    types: COW_ORDER_TYPES,
    primaryType: 'Order',
    message: cowOrderTypedMessage(order),
  })

  params.onStatus?.('Submitting the CoW order…')
  const orderUid = await submitCowOrder({
    chainId: params.chainId,
    order: {
      ...order,
      sellAmount: order.sellAmount.toString(),
      buyAmount: order.buyAmount.toString(),
      feeAmount: '0',
      appData: quote.appData,
      appDataHash: quote.appDataHash,
      signature,
      signingScheme: 'eip712',
      from: owner,
      quoteId: quote.response.id,
    },
  })

  const status = await waitForCowOrder(params.chainId, orderUid, params.onStatus)
  return {
    orderUid,
    explorerUrl: cowExplorerOrderUrl(params.chainId, orderUid),
    status,
  }
}

async function executeCowNativeSell(params: {
  chainId: WagmiChainId
  owner: `0x${string}`
  buyToken: string
  sellAmount: bigint
  slippageBips: number
  onStatus?: (message: string) => void
}): Promise<ExecuteCowSwapResult> {
  const balance = await getBalance(wagmiConfig, { address: params.owner, chainId: params.chainId })
  if (balance.value < params.sellAmount) throw new Error('Insufficient sell balance')
  if (balance.value === params.sellAmount) throw new Error('Leave ETH in the wallet for gas')

  params.onStatus?.('Requesting a verified CoW quote…')
  const quote = await fetchCowSellQuote({
    chainId: params.chainId,
    sellToken: NATIVE_EVM_ASSET,
    buyToken: params.buyToken,
    sellAmountBeforeFee: params.sellAmount,
    owner: params.owner,
    slippageBips: params.slippageBips,
    priceQuality: 'verified',
  })
  if (quote.response.verified !== true) {
    throw new Error('CoW could not verify this quote')
  }
  if (quote.response.id == null) {
    throw new Error('CoW quote is missing an id')
  }

  const expirationMs = Date.parse(quote.response.expiration)
  if (Number.isFinite(expirationMs) && Date.now() >= expirationMs) {
    throw new Error('CoW quote expired. Try again.')
  }

  params.onStatus?.('Registering CoW order metadata…')
  const registeredHash = await registerCowAppData(params.chainId, quote.appData)
  if (registeredHash.toLowerCase() !== quote.appDataHash.toLowerCase()) {
    throw new Error('CoW appData hash mismatch')
  }

  const sellAmount = BigInt(quote.response.quote.sellAmount) + BigInt(quote.response.quote.feeAmount)
  const buyAmount = applySellSlippage(BigInt(quote.response.quote.buyAmount), params.slippageBips)
  const order = buildCowEthFlowOrder({
    buyToken: quote.response.quote.buyToken,
    receiver: params.owner,
    sellAmount,
    buyAmount,
    appDataHash: quote.appDataHash,
    validTo: quote.response.quote.validTo,
    quoteId: quote.response.id,
  })

  params.onStatus?.('Confirm the ETH swap in your wallet…')
  const hash = await writeContract(wagmiConfig, {
    address: COW_ETH_FLOW_ADDRESS,
    abi: COW_ETH_FLOW_ABI,
    functionName: 'createOrder',
    args: [order],
    value: order.sellAmount + order.feeAmount,
    chainId: params.chainId,
  })
  await waitForTransactionReceipt(wagmiConfig, { hash, chainId: params.chainId })

  const orderUid = cowEthFlowOrderUid(params.chainId, order)
  const status = await waitForCowOrder(params.chainId, orderUid, params.onStatus)
  return {
    orderUid,
    explorerUrl: cowExplorerOrderUrl(params.chainId, orderUid),
    status,
  }
}

export { formatCowError }
