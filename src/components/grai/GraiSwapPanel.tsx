import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, Settings } from 'lucide-react'
import { toast } from 'react-toastify'
import { useGraiDeployment } from '../../grai/GraiDeploymentProvider'
import { FALLBACK_GRAI_ASSETS } from '../../grai/knownMints'
import { formatTokenBalance, normalizeDecimalInput } from '../../grai/onchain'
import { GRAI_DECIMALS } from '../../grai/tokenomics'
import { GRAI_DECIMALS_EVM } from '../../grai/evm/constants'
import { executeCowSwap, formatCowError, parseCowSellAmount } from '../../grai/cow'
import { isCowChainSupported } from '../../grai/cow/config'
import { useCowSwapQuote } from '../../hooks/useCowSwapQuote'
import { useGraiAssets } from '../../hooks/useGraiAssets'
import { useWalletAssetBalance } from '../../hooks/useWalletAssetBalance'
import { assetUrl } from '../../utils/appPaths'
import { useActiveWallet } from '../../wallets/useActiveWallet'
import { useEvmWallet } from '../../wallets/useEvmWallet'
import { useSolanaWallet } from '../../wallets/useSolanaWallet'
import { GraiAmountInput, type GraiAmountAsset } from './GraiAmountInput'
import { GraiActionConnectWalletButton } from './GraiWalletAction'

const SLIPPAGE_PRESETS = ['0.1', '0.5', '1.0'] as const

function formatSwapRate(params: {
  sellAmount: string
  sellDecimals: number
  buyAmount: bigint
  buyDecimals: number
  sellSymbol: string
  buySymbol: string
}): string {
  try {
    const sellRaw = parseCowSellAmount(params.sellAmount, params.sellDecimals)
    const oneSell = 10n ** BigInt(params.sellDecimals)
    const buyForOne = (params.buyAmount * oneSell) / sellRaw
    const formatted = formatTokenBalance(buyForOne, params.buyDecimals, Math.min(params.buyDecimals, 6), 'floor')
    return `1 ${params.sellSymbol} ≈ ${formatted} ${params.buySymbol}`
  } catch {
    return `1 ${params.sellSymbol} ≈ — ${params.buySymbol}`
  }
}

export function GraiSwapPanel() {
  const { chainKind, solana, staticSolana, evm } = useGraiDeployment()
  const { assets: graiAssets } = useGraiAssets()
  const activeWallet = useActiveWallet()
  const solanaWallet = useSolanaWallet()
  const evmWallet = useEvmWallet()
  const isWalletConnected =
    chainKind === 'solana'
      ? solanaWallet.isConnected || Boolean(solanaWallet.address || solanaWallet.publicKey)
      : chainKind === 'evm'
        ? evmWallet.isConnected
        : activeWallet.isConnected

  const graiMintAddress =
    chainKind === 'evm' && evm
      ? (evm.graiToken ?? evm.protocolAddress ?? '')
      : solana?.graiMint.toBase58() ?? staticSolana?.graiMint.toBase58() ?? ''

  const graiAsset = useMemo<GraiAmountAsset>(
    () => ({
      icon: assetUrl('grai.png'),
      symbol: 'GRAI',
      address: graiMintAddress,
    }),
    [graiMintAddress],
  )

  const listedAssets = useMemo<GraiAmountAsset[]>(() => {
    const listedSource = graiAssets.length > 0 ? graiAssets : FALLBACK_GRAI_ASSETS
    return listedSource
      .filter((asset) => asset.symbol.toUpperCase() !== 'GRAI')
      .map((asset) => ({
        icon: asset.icon.src,
        symbol: asset.symbol,
        address: asset.mint,
      }))
  }, [graiAssets])

  const allAssets = useMemo(() => [graiAsset, ...listedAssets], [graiAsset, listedAssets])

  const [sellSymbol, setSellSymbol] = useState('GRAI')
  const [buySymbol, setBuySymbol] = useState('')
  const [sellAmount, setSellAmount] = useState('')
  const [buyAmount, setBuyAmount] = useState('')
  const [slippagePct, setSlippagePct] = useState('0.5')
  const [isSlippageOpen, setIsSlippageOpen] = useState(false)
  const [isSwapping, setIsSwapping] = useState(false)
  const [swapStatus, setSwapStatus] = useState<string | null>(null)
  const slippageWrapRef = useRef<HTMLDivElement>(null)

  // Keep buy/sell on valid, distinct assets. GRAI may sit on either side (flip).
  useEffect(() => {
    const sellOk = Boolean(sellSymbol && allAssets.some((a) => a.symbol === sellSymbol))
    const buyOk =
      Boolean(buySymbol && allAssets.some((a) => a.symbol === buySymbol)) &&
      buySymbol !== sellSymbol
    if (sellOk && buyOk) return

    const nextSell =
      (sellOk ? sellSymbol : null) ??
      allAssets.find((a) => a.symbol === 'GRAI')?.symbol ??
      allAssets[0]?.symbol
    if (!nextSell) return
    if (!sellOk) setSellSymbol(nextSell)

    const nextBuy =
      (buyOk && buySymbol !== nextSell ? buySymbol : null) ??
      listedAssets.find((a) => a.symbol !== nextSell)?.symbol ??
      allAssets.find((a) => a.symbol !== nextSell)?.symbol
    if (nextBuy && nextBuy !== buySymbol) setBuySymbol(nextBuy)
  }, [allAssets, buySymbol, listedAssets, sellSymbol])

  useEffect(() => {
    if (!isSlippageOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!slippageWrapRef.current?.contains(target)) {
        setIsSlippageOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsSlippageOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isSlippageOpen])

  const sellAsset = useMemo(
    () => allAssets.find((a) => a.symbol === sellSymbol) ?? graiAsset,
    [allAssets, graiAsset, sellSymbol],
  )
  const buyAsset = useMemo(
    () =>
      allAssets.find((a) => a.symbol === buySymbol) ??
      listedAssets[0] ??
      graiAsset,
    [allAssets, buySymbol, graiAsset, listedAssets],
  )

  const sellAssets = useMemo(
    () => allAssets.filter((a) => a.symbol !== buyAsset.symbol),
    [allAssets, buyAsset.symbol],
  )
  const buyAssets = useMemo(
    () => allAssets.filter((a) => a.symbol !== sellAsset.symbol),
    [allAssets, sellAsset.symbol],
  )

  const {
    balanceLabel: sellBalanceLabel,
    maxAmount: sellMaxAmount,
    decimals: sellDecimals,
    raw: sellBalanceRaw,
    isLoading: sellBalanceLoading,
  } = useWalletAssetBalance(sellAsset.address || undefined, sellAsset.symbol)

  const {
    balanceLabel: buyBalanceLabel,
    maxAmount: buyMaxAmount,
    decimals: buyDecimals,
    isLoading: buyBalanceLoading,
  } = useWalletAssetBalance(buyAsset.address || undefined, buyAsset.symbol)

  const graiDecimals = chainKind === 'evm' ? GRAI_DECIMALS_EVM : GRAI_DECIMALS
  const resolvedSellDecimals = sellDecimals ?? (sellAsset.symbol === 'GRAI' ? graiDecimals : null)
  const resolvedBuyDecimals = buyDecimals ?? (buyAsset.symbol === 'GRAI' ? graiDecimals : null)
  const cowReady = chainKind === 'evm' && evm != null && isCowChainSupported(evm.chainId)

  const quote = useCowSwapQuote({
    enabled: cowReady,
    chainId: evm?.chainId ?? null,
    sellToken: sellAsset.address,
    buyToken: buyAsset.address,
    sellAmount,
    sellDecimals: resolvedSellDecimals,
    owner: evmWallet.address,
    slippagePct,
  })

  useEffect(() => {
    if (!cowReady) {
      setBuyAmount('')
      return
    }
    if (quote.expectedBuyAmount != null && resolvedBuyDecimals != null) {
      setBuyAmount(
        formatTokenBalance(
          quote.expectedBuyAmount,
          resolvedBuyDecimals,
          Math.min(resolvedBuyDecimals, 8),
          'floor',
        ),
      )
      return
    }
    if (!quote.isQuoting) setBuyAmount('')
  }, [cowReady, quote.expectedBuyAmount, quote.isQuoting, resolvedBuyDecimals])

  const handleFlip = useCallback(() => {
    const nextSell = buySymbol
    const nextBuy = sellSymbol
    if (!nextSell || !nextBuy || nextSell === nextBuy) return
    setSellSymbol(nextSell)
    setBuySymbol(nextBuy)
    setSellAmount(buyAmount)
    setBuyAmount(sellAmount)
  }, [buyAmount, buySymbol, sellAmount, sellSymbol])

  const rateLabel = useMemo(() => {
    if (!sellAsset || !buyAsset) return '—'
    if (quote.expectedBuyAmount != null && resolvedSellDecimals != null && resolvedBuyDecimals != null && sellAmount) {
      return formatSwapRate({
        sellAmount,
        sellDecimals: resolvedSellDecimals,
        buyAmount: quote.expectedBuyAmount,
        buyDecimals: resolvedBuyDecimals,
        sellSymbol: sellAsset.symbol,
        buySymbol: buyAsset.symbol,
      })
    }
    return `1 ${sellAsset.symbol} ≈ — ${buyAsset.symbol}`
  }, [
    buyAsset,
    quote.expectedBuyAmount,
    resolvedBuyDecimals,
    resolvedSellDecimals,
    sellAmount,
    sellAsset,
  ])

  const insufficientBalance = useMemo(() => {
    if (!isWalletConnected || !sellAmount || resolvedSellDecimals == null) return false
    try {
      return parseCowSellAmount(sellAmount, resolvedSellDecimals) > sellBalanceRaw
    } catch {
      return false
    }
  }, [isWalletConnected, resolvedSellDecimals, sellAmount, sellBalanceRaw])

  const walletNeedsNetworkSwitch =
    chainKind === 'evm' && evm != null && evmWallet.isConnected && evmWallet.chainId !== evm.chainId

  const swapDisabled =
    isSwapping ||
    !cowReady ||
    quote.isQuoting ||
    !quote.quote ||
    Boolean(quote.error) ||
    insufficientBalance

  const swapLabel = isSwapping
    ? 'Swapping…'
    : walletNeedsNetworkSwitch
      ? `Switch to ${evm?.chainName ?? 'network'}`
      : quote.isQuoting
        ? 'Quoting…'
        : insufficientBalance
          ? 'Insufficient balance'
          : 'Swap'

  const note = useMemo(() => {
    if (chainKind === 'solana') {
      return 'CoW Swap is wired for EVM GRAI. Solana quotes stay unavailable on this deployment.'
    }
    if (!cowReady) return 'CoW Swap is unavailable on this network.'
    if (swapStatus) return swapStatus
    if (quote.error) return quote.error
    if (quote.isQuoting) return 'Fetching a CoW Swap quote…'
    if (quote.minBuyAmount != null && resolvedBuyDecimals != null) {
      const minLabel = formatTokenBalance(
        quote.minBuyAmount,
        resolvedBuyDecimals,
        Math.min(resolvedBuyDecimals, 8),
        'floor',
      )
      return `CoW Swap quote. Minimum received ${minLabel} ${buyAsset.symbol} after slippage.`
    }
    return 'Swap GRAI or a listed asset through CoW Swap on Arbitrum.'
  }, [
    buyAsset.symbol,
    chainKind,
    cowReady,
    quote.error,
    quote.isQuoting,
    quote.minBuyAmount,
    resolvedBuyDecimals,
    swapStatus,
  ])

  const handleSwap = useCallback(async () => {
    if (!evm || resolvedSellDecimals == null) return
    if (walletNeedsNetworkSwitch) {
      try {
        await evmWallet.switchToChainAsync(evm.chainId)
      } catch (error) {
        toast.error(formatCowError(error))
      }
      return
    }
    if (swapDisabled) return

    setIsSwapping(true)
    setSwapStatus('Preparing CoW Swap…')
    const toastId = toast.loading('Submitting CoW Swap…')
    try {
      const result = await executeCowSwap({
        chainId: evm.chainId,
        sellToken: sellAsset.address,
        buyToken: buyAsset.address,
        sellAmountInput: sellAmount,
        sellDecimals: resolvedSellDecimals,
        slippagePct,
        onStatus: setSwapStatus,
      })
      const filled = result.status === 'fulfilled'
      const message = filled
        ? `Swap filled. Order ${result.orderUid.slice(0, 10)}…`
        : `Order submitted and still open. ${result.orderUid.slice(0, 10)}…`
      setSwapStatus(message)
      toast.update(toastId, {
        render: result.explorerUrl ? (
          <a href={result.explorerUrl} target="_blank" rel="noreferrer">
            {message}
          </a>
        ) : (
          message
        ),
        type: filled ? 'success' : 'info',
        isLoading: false,
        autoClose: 8000,
      })
    } catch (error) {
      const message = formatCowError(error)
      setSwapStatus(message)
      toast.update(toastId, {
        render: message,
        type: 'error',
        isLoading: false,
        autoClose: 6000,
      })
    } finally {
      setIsSwapping(false)
    }
  }, [
    buyAsset.address,
    evm,
    evmWallet,
    resolvedSellDecimals,
    sellAmount,
    sellAsset.address,
    slippagePct,
    swapDisabled,
    walletNeedsNetworkSwitch,
  ])

  return (
    <div className="grai-actions-row grai-actions-row-mint">
      <div className="grai-action-card grai-mint">
        <div className="grai-action-content">
          <div className="grai-swap-controls" role="group" aria-label="Swap GRAI on DEX">
            <div className="grai-swap-stack">
              <div className="grai-swap-leg is-sell">
                <GraiAmountInput
                  key={`sell-${sellAsset.symbol}`}
                  label="FROM"
                  assets={sellAssets}
                  defaultAsset={sellAsset.symbol}
                  value={sellAmount}
                  onValueChange={setSellAmount}
                  onAssetChange={(asset) => setSellSymbol(asset.symbol)}
                  balanceLabel={isWalletConnected ? sellBalanceLabel : '—'}
                  balanceLoading={sellBalanceLoading}
                  balancePrefix="Available:"
                  maxAmount={sellMaxAmount}
                  decimals={resolvedSellDecimals}
                  usdLabel="$0.00"
                  keepUsdForGrai
                  showPresets
                  presetsInHeader
                  showAssetDetail
                  disabled={isSwapping}
                />
              </div>

              <div className="grai-swap-flip-row">
                <button
                  type="button"
                  className="grai-swap-flip-btn"
                  onClick={handleFlip}
                  aria-label={`Flip ${sellAsset.symbol} and ${buyAsset.symbol}`}
                  title="Flip tokens"
                  disabled={isSwapping}
                >
                  <ArrowDownUp aria-hidden="true" />
                </button>
              </div>

              <div className="grai-swap-leg is-buy">
                <GraiAmountInput
                  key={`buy-${buyAsset.symbol}`}
                  label="TO"
                  assets={buyAssets}
                  defaultAsset={buyAsset.symbol}
                  value={buyAmount}
                  onValueChange={setBuyAmount}
                  onAssetChange={(asset) => setBuySymbol(asset.symbol)}
                  balanceLabel={isWalletConnected ? buyBalanceLabel : '—'}
                  balanceLoading={buyBalanceLoading}
                  balancePrefix="Available:"
                  maxAmount={buyMaxAmount}
                  decimals={resolvedBuyDecimals}
                  usdLabel="$0.00"
                  keepUsdForGrai
                  showPresets={false}
                  showAssetDetail
                  amountReadOnly
                  disabled={isSwapping}
                />
              </div>
            </div>

            <div className="grai-swap-meta" aria-live="polite">
              <span className="grai-swap-meta-rate">{rateLabel}</span>
              <div className="grai-swap-meta-slippage grai-yield-auction-slippage" ref={slippageWrapRef}>
                <button
                  type="button"
                  className={`grai-swap-slippage-trigger${isSlippageOpen ? ' is-open' : ''}`}
                  aria-label="Set slippage"
                  aria-expanded={isSlippageOpen}
                  aria-haspopup="dialog"
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setIsSlippageOpen((open) => !open)
                  }}
                >
                  <span>Slippage {slippagePct.trim() || '0'}%</span>
                  <Settings size={14} strokeWidth={2.2} aria-hidden="true" />
                </button>
                {isSlippageOpen ? (
                  <div
                    className="grai-yield-auction-slippage-popover"
                    role="dialog"
                    aria-label="Slippage settings"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <span className="grai-yield-auction-slippage-title">Slippage</span>
                    <span className="grai-yield-auction-slippage-input-wrap">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="grai-yield-auction-slippage-input"
                        value={slippagePct}
                        onChange={(event) =>
                          setSlippagePct(normalizeDecimalInput(event.target.value, 2))
                        }
                        aria-label="Slippage percent"
                        autoFocus
                      />
                      <span className="grai-yield-auction-slippage-suffix">%</span>
                    </span>
                    <div className="grai-amount-preset-btns" aria-label="Slippage presets">
                      {SLIPPAGE_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={`grai-amount-preset-btn${slippagePct === preset ? ' is-active' : ''}`}
                          onClick={() => setSlippagePct(preset)}
                        >
                          {preset}%
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            {isWalletConnected ? (
              <div className="grai-action-submit">
                <button
                  type="button"
                  className="grai-mint-btn"
                  disabled={walletNeedsNetworkSwitch ? isSwapping : swapDisabled}
                  title={quote.error ?? undefined}
                  onClick={() => void handleSwap()}
                >
                  {swapLabel}
                </button>
              </div>
            ) : (
              <GraiActionConnectWalletButton />
            )}

            <p
              className={`grai-liquidation-buyback-vote-note${quote.error || (swapStatus && /fail|error|no cow|cancelled|expired|insufficient/i.test(swapStatus)) ? ' is-error' : ''}`}
            >
              {note}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
