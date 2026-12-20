import { getAddress, type Address, type Hex } from 'viem'
import type { CowQuoteResponse } from './client'

export type CowSignedOrder = {
  sellToken: Address
  buyToken: Address
  receiver: Address
  sellAmount: bigint
  buyAmount: bigint
  validTo: number
  appData: Hex
  feeAmount: bigint
  kind: 'sell'
  partiallyFillable: false
  sellTokenBalance: 'erc20'
  buyTokenBalance: 'erc20'
}

export function slippagePercentToBips(slippagePct: string): number {
  const value = Number(slippagePct)
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('Enter a valid slippage')
  }
  if (value > 50) {
    throw new Error('Slippage must be 50% or less')
  }
  return Math.round(value * 100)
}

export function applySellSlippage(quotedBuy: bigint, slippageBips: number): bigint {
  if (slippageBips <= 0) return quotedBuy
  const minBuy = quotedBuy - (quotedBuy * BigInt(slippageBips)) / 10_000n
  if (minBuy <= 0n) throw new Error('Slippage leaves no minimum output')
  return minBuy
}

export function buildCowSellOrder(params: {
  quote: CowQuoteResponse
  appDataHash: Hex
  owner: Address
  slippageBips: number
}): CowSignedOrder {
  const sellAmount = BigInt(params.quote.quote.sellAmount) + BigInt(params.quote.quote.feeAmount)
  const buyAmount = applySellSlippage(BigInt(params.quote.quote.buyAmount), params.slippageBips)
  const receiverRaw = params.quote.quote.receiver
  const receiver =
    !receiverRaw || receiverRaw === '0x0000000000000000000000000000000000000000'
      ? params.owner
      : getAddress(receiverRaw)

  return {
    sellToken: getAddress(params.quote.quote.sellToken),
    buyToken: getAddress(params.quote.quote.buyToken),
    receiver,
    sellAmount,
    buyAmount,
    validTo: params.quote.quote.validTo,
    appData: params.appDataHash,
    feeAmount: 0n,
    kind: 'sell',
    partiallyFillable: false,
    sellTokenBalance: 'erc20',
    buyTokenBalance: 'erc20',
  }
}

export function cowOrderTypedMessage(order: CowSignedOrder) {
  return {
    sellToken: order.sellToken,
    buyToken: order.buyToken,
    receiver: order.receiver,
    sellAmount: order.sellAmount,
    buyAmount: order.buyAmount,
    validTo: order.validTo,
    appData: order.appData,
    feeAmount: order.feeAmount,
    kind: order.kind,
    partiallyFillable: order.partiallyFillable,
    sellTokenBalance: order.sellTokenBalance,
    buyTokenBalance: order.buyTokenBalance,
  }
}
