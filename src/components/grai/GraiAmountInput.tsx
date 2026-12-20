import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatTokenBalance, normalizeDecimalInput, parseTokenAmount } from '../../grai/onchain'
import { GraiAssetSelect, type GraiAssetSelectMenuOption } from './GraiAssetSelect'

export type GraiAmountAsset = {
  icon: string
  symbol: string
  address: string
  /** Optional secondary line in the dropdown (e.g. claimable balance). */
  detail?: string
}

type Props = {
  label: string
  assets: GraiAmountAsset[]
  defaultAsset?: string
  value: string
  onValueChange: (value: string) => void
  onAssetChange?: (asset: GraiAmountAsset) => void
  balanceLabel: string
  /** Prefix before the balance amount. Defaults to "Available:". */
  balancePrefix?: string
  /** Pulse the balance under the asset select while wallet / claim data loads. */
  balanceLoading?: boolean
  balanceTopLabel?: string
  /** Caption under the in-field MAX button (e.g. bucket remaining). */
  maxSubLabel?: string
  maxAmount: string
  decimals: number | null
  usdLabel?: string
  /** Right-aligned grey text on the USD row (e.g. `balance: 12.5` for deposit). */
  usdTrailingLabel?: string
  /** Keep the USD row visible for GRAI even when there is no trailing label. */
  keepUsdForGrai?: boolean
  footerStartLabel?: string
  showPresets?: boolean
  /** @deprecated Detail under the asset select always shows wallet balance. */
  showVolatility?: boolean
  /**
   * Fill-field layout (matches bribe/auction amount card):
   * escrow/balance above the card; label + presets above input inside the card.
   */
  presetsUnderLabel?: boolean
  /** Put MAX in the header row (same line as the label) instead of beside the input. */
  presetsInHeader?: boolean
  /** When false, hide the balance/detail line under the asset symbol. */
  showAssetDetail?: boolean
  /** Rendered under the footer row inside the amount card. */
  afterFooter?: ReactNode
  /** Greys out amount + asset select and blocks interaction. */
  disabled?: boolean
  /** Locks the amount field while the asset select stays usable. */
  amountReadOnly?: boolean
  /** Custom dropdown options (e.g. bribe voters). Trigger still shows the selected asset. */
  selectMenuOptions?: GraiAssetSelectMenuOption[]
  selectedMenuId?: string | null
  onSelectMenuOption?: (id: string) => void
  selectMenuAriaLabel?: string
  selectAriaLabel?: string
  selectMenuLeadingAction?: { label: string; onClick: () => void } | null
}

export function GraiAmountInput({
  label,
  assets,
  defaultAsset,
  value,
  onValueChange,
  onAssetChange,
  balanceLabel,
  balancePrefix = 'Available:',
  balanceLoading = false,
  balanceTopLabel,
  maxSubLabel,
  maxAmount,
  decimals,
  usdLabel,
  usdTrailingLabel,
  keepUsdForGrai = false,
  footerStartLabel,
  showPresets = true,
  showVolatility: _showVolatility = true,
  presetsUnderLabel = false,
  presetsInHeader = false,
  showAssetDetail = true,
  afterFooter,
  disabled = false,
  amountReadOnly = false,
  selectMenuOptions,
  selectedMenuId,
  onSelectMenuOption,
  selectMenuAriaLabel,
  selectAriaLabel,
  selectMenuLeadingAction = null,
}: Props) {
  const [selectedSymbol, setSelectedSymbol] = useState<string | undefined>(defaultAsset)

  const selectedAsset = useMemo(
    () =>
      assets.find((asset) => asset.symbol === selectedSymbol) ??
      assets.find((asset) => asset.symbol === defaultAsset) ??
      assets[0],
    [assets, defaultAsset, selectedSymbol],
  )

  const onAssetChangeRef = useRef(onAssetChange)
  useEffect(() => {
    onAssetChangeRef.current = onAssetChange
  })

  // Notify parent only when the selected asset identity changes — not when the
  // parent recreates the `assets` array (e.g. balance detail refresh), which
  // would otherwise loop: onAssetChange → setState → new assets → new
  // selectedAsset reference → onAssetChange → …
  const selectedAssetKey = selectedAsset
    ? `${selectedAsset.symbol}\0${selectedAsset.address}`
    : ''
  const lastNotifiedAssetKeyRef = useRef<string>('')
  useEffect(() => {
    if (!selectedAsset || !selectedAssetKey) return
    if (lastNotifiedAssetKeyRef.current === selectedAssetKey) return
    lastNotifiedAssetKeyRef.current = selectedAssetKey
    onAssetChangeRef.current?.(selectedAsset)
  }, [selectedAsset, selectedAssetKey])

  const applyFraction = useCallback(
    (fraction: number) => {
      if (!maxAmount) return
      if (fraction >= 1) {
        onValueChange(maxAmount)
        return
      }
      if (decimals === null) return
      try {
        const maxRaw = parseTokenAmount(maxAmount, decimals)
        const amountRaw = (maxRaw * BigInt(Math.round(fraction * 100))) / 100n
        onValueChange(formatTokenBalance(amountRaw, decimals))
      } catch {
        // ignore an unparsable balance
      }
    },
    [decimals, maxAmount, onValueChange],
  )

  const useFillLayout = Boolean(presetsUnderLabel)
  const showPresetsInHeader = showPresets && (useFillLayout || presetsInHeader)
  const showPresetsInField = showPresets && !useFillLayout && !presetsInHeader
  const showFooter = Boolean(footerStartLabel)
  const showMetaAboveField = useFillLayout && Boolean(balanceTopLabel || balanceLabel)
  const isGraiAsset = selectedAsset?.symbol.toUpperCase() === 'GRAI'
  const balanceText =
    balanceLabel.replace(new RegExp(`\\s*${selectedAsset?.symbol ?? ''}$`), '').trim() || balanceLabel
  const isBalanceLoading = balanceLoading || balanceText === '…' || balanceLabel.trim() === '…'
  const showUsdSlot = Boolean(usdLabel || usdTrailingLabel)
  const usdCollapsed = Boolean(usdLabel) && !usdTrailingLabel && isGraiAsset && !keepUsdForGrai
  const usdStartIsPlaceholder =
    !value.trim() ||
    !usdLabel ||
    /^\$?0(\.0+)?$/.test(usdLabel.replace(/,/g, '').trim())
  const assetSelectDetailLabel =
    showAssetDetail && !isBalanceLoading ? balanceText : null
  const assetSelectDetailLoading = showAssetDetail && isBalanceLoading
  const presetDisabled = disabled || !maxAmount
  const presetButtons = showPresets ? (
    <div
      className={`grai-amount-preset-btns${showPresetsInHeader ? ' is-expandable' : ''}`}
      aria-label="Amount presets"
    >
      {showPresetsInHeader ? (
        <span className="grai-amount-preset-btns-extra">
          <button
            type="button"
            className="grai-amount-preset-btn"
            onClick={() => applyFraction(0.25)}
            disabled={presetDisabled}
          >
            25%
          </button>
          <button
            type="button"
            className="grai-amount-preset-btn"
            onClick={() => applyFraction(0.5)}
            disabled={presetDisabled}
          >
            50%
          </button>
          <button
            type="button"
            className="grai-amount-preset-btn"
            onClick={() => applyFraction(0.75)}
            disabled={presetDisabled}
          >
            75%
          </button>
        </span>
      ) : null}
      <button
        type="button"
        className="grai-amount-preset-btn"
        onClick={() => applyFraction(1)}
        disabled={presetDisabled}
      >
        MAX
      </button>
    </div>
  ) : null

  const card = (
    <div className={`grai-amount-input${useFillLayout ? ' is-fill-layout' : ''}${disabled ? ' is-disabled' : ''}`}>
      <div
        className={[
          'grai-amount-input-header',
          !useFillLayout && balanceTopLabel ? 'has-balance-top' : '',
          useFillLayout ? 'is-fill-header' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {!useFillLayout && balanceTopLabel ? (
          <span className="grai-amount-input-balance-top" aria-live="polite">
            {balanceTopLabel}
          </span>
        ) : null}
        <span className="grai-amount-input-label">{label}</span>
        {showPresetsInHeader ? (
          <span className="grai-amount-input-tools">{presetButtons}</span>
        ) : null}
      </div>
      <div className="grai-amount-input-field">
        <div className="grai-amount-input-main">
          <div
            className={[
              'grai-amount-input-value-col',
              showUsdSlot ? 'has-usd' : '',
              usdCollapsed ? 'is-usd-collapsed' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <input
              type="text"
              inputMode="decimal"
              className="grai-amount-input-control"
              placeholder="0.00"
              value={value}
              onChange={(e) => {
                if (amountReadOnly) return
                onValueChange(normalizeDecimalInput(e.target.value, decimals ?? 9))
              }}
              aria-label={label}
              disabled={disabled}
              readOnly={disabled || amountReadOnly}
            />
          </div>
          {showPresetsInField ? (
            <div className={`grai-amount-input-max${maxSubLabel ? ' has-sub' : ''}`} aria-label="Amount presets">
              <button
                type="button"
                className="grai-amount-preset-btn grai-amount-preset-btn--field"
                onClick={() => applyFraction(1)}
                disabled={disabled || !maxAmount}
              >
                MAX
              </button>
              {maxSubLabel ? (
                <span className="grai-amount-input-max-sub" title={maxSubLabel}>
                  {maxSubLabel}
                </span>
              ) : null}
            </div>
          ) : null}
          {showUsdSlot ? (
            <span
              className={[
                'grai-amount-input-usd',
                !value.trim() && !usdTrailingLabel ? 'is-placeholder' : '',
                usdCollapsed ? 'is-collapsed' : '',
                usdTrailingLabel ? 'has-trailing' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-live="polite"
              aria-hidden={usdCollapsed}
            >
              {usdLabel ? (
                <span className={`grai-amount-input-usd-start${usdStartIsPlaceholder ? ' is-placeholder' : ''}`}>
                  {usdLabel}
                </span>
              ) : (
                <span />
              )}
              {usdTrailingLabel ? (
                <span className="grai-amount-input-usd-trailing">{usdTrailingLabel}</span>
              ) : null}
            </span>
          ) : null}
        </div>
        <GraiAssetSelect
          assets={assets}
          selected={selectedAsset}
          onSelect={(asset) => setSelectedSymbol(asset.symbol)}
          detailLabel={assetSelectDetailLabel}
          detailAriaLabel={
            assetSelectDetailLoading
              ? 'Loading balance'
              : assetSelectDetailLabel
                ? `${balancePrefix} ${balanceText}`.replace(/\s+/g, ' ').trim()
                : undefined
          }
          detailLoading={assetSelectDetailLoading}
          disabled={disabled}
          ariaLabel={selectAriaLabel}
          menuOptions={selectMenuOptions}
          selectedMenuId={selectedMenuId}
          onSelectMenuOption={onSelectMenuOption}
          menuAriaLabel={selectMenuAriaLabel}
          menuLeadingAction={selectMenuLeadingAction}
        />
      </div>
      {showFooter ? (
        <div className="grai-amount-input-footer">
          {footerStartLabel ? (
            <span
              className={`grai-amount-input-footer-start${value.trim() ? '' : ' is-placeholder'}`}
              aria-live="polite"
            >
              {footerStartLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      {afterFooter ? <div className="grai-amount-input-after-footer">{afterFooter}</div> : null}
    </div>
  )

  if (!useFillLayout) return card

  return (
    <div className="grai-amount-input-fill-wrap">
      {showMetaAboveField ? (
        <div className="grai-amount-input-meta">
          {balanceTopLabel ? (
            <span className="grai-amount-input-balance-top" aria-live="polite">
              {balanceTopLabel}
            </span>
          ) : (
            <span />
          )}
          <span className="grai-amount-input-balance" aria-label={`Balance of ${selectedAsset?.symbol ?? 'asset'}`}>
            {balancePrefix} {balanceText}
          </span>
        </div>
      ) : null}
      {card}
    </div>
  )
}
