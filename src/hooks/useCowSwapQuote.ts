import { useEffect, useState } from 'react'
import { fetchCowSellQuote, formatCowError, type CowQuoteResponse } from '../grai/cow/client'
import { isCowChainSupported } from '../grai/cow/config'
import { applySellSlippage, slippagePercentToBips } from '../grai/cow/order'
import { parseCowSellAmount } from '../grai/cow/executeCowSwap'

const QUOTE_DEBOUNCE_MS = 1100

export type CowSwapQuoteState = {
  quote: CowQuoteResponse | null
  expectedBuyAmount: bigint | null
  minBuyAmount: bigint | null
  isQuoting: boolean
  error: string | null
}

const EMPTY: CowSwapQuoteState = {
  quote: null,
  expectedBuyAmount: null,
  minBuyAmount: null,
  isQuoting: false,
  error: null,
}

export function useCowSwapQuote(params: {
  enabled: boolean
  chainId: number | null
  sellToken: string
  buyToken: string
  sellAmount: string
  sellDecimals: number | null
  owner?: string | null
  slippagePct: string
}): CowSwapQuoteState {
  const [state, setState] = useState<CowSwapQuoteState>(EMPTY)

  useEffect(() => {
    if (!params.enabled || params.chainId == null || !isCowChainSupported(params.chainId)) {
      setState(EMPTY)
      return
    }
    if (!params.sellToken || !params.buyToken || params.sellDecimals == null) {
      setState(EMPTY)
      return
    }
    if (!params.sellAmount.trim()) {
      setState(EMPTY)
      return
    }

    let sellAmount: bigint
    let slippageBips: number
    try {
      sellAmount = parseCowSellAmount(params.sellAmount, params.sellDecimals)
      slippageBips = slippagePercentToBips(params.slippagePct || '0')
    } catch (error) {
      setState({ ...EMPTY, error: formatCowError(error) })
      return
    }

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setState((prev) => ({ ...prev, isQuoting: true, error: null }))
      void fetchCowSellQuote({
        chainId: params.chainId as number,
        sellToken: params.sellToken,
        buyToken: params.buyToken,
        sellAmountBeforeFee: sellAmount,
        owner: params.owner,
        slippageBips,
        priceQuality: 'fast',
        signal: controller.signal,
      })
        .then((result) => {
          if (controller.signal.aborted) return
          const expectedBuyAmount = BigInt(result.response.quote.buyAmount)
          setState({
            quote: result.response,
            expectedBuyAmount,
            minBuyAmount: applySellSlippage(expectedBuyAmount, slippageBips),
            isQuoting: false,
            error: null,
          })
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return
          setState({ ...EMPTY, error: formatCowError(error) })
        })
    }, QUOTE_DEBOUNCE_MS)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [
    params.buyToken,
    params.chainId,
    params.enabled,
    params.owner,
    params.sellAmount,
    params.sellDecimals,
    params.sellToken,
    params.slippagePct,
  ])

  return state
}
