import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { shouldGateGraiNetworks } from '../grai/networkGating'
import { isGrsTestnetPinned } from '../grs/networkEnvPin'
import { useWalletContext } from '../wallets/walletContext'
import { useEvmWallet } from '../wallets/useEvmWallet'
import {
  preferredEvmChainId,
  type NetworkEnv,
} from '../wallets/networkEnv'
import './HeaderSettingsPopover.css'

function SegmentedToggle<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: T
  options: { value: T; icon: JSX.Element; label: string; disabled?: boolean }[]
  onChange: (value: T) => void
  ariaLabel: string
  className?: string
}) {
  const activeIndex = options.findIndex((option) => option.value === value)

  return (
    <div
      className={`header-settings-segmented${activeIndex === 1 ? ' is-second-active' : ''}${className ? ` ${className}` : ''}`}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`header-settings-segment${value === option.value ? ' is-active' : ''}`}
          onClick={() => {
            if (option.disabled) return
            onChange(option.value)
          }}
          disabled={option.disabled}
          aria-pressed={value === option.value}
          aria-label={option.label}
          title={option.disabled ? `${option.label} (unavailable here)` : option.label}
        >
          {option.icon}
        </button>
      ))}
    </div>
  )
}

export function HeaderSettingsPopover({
  placement = 'header',
}: {
  placement?: 'header' | 'footer'
}) {
  const [isOpen, setIsOpen] = useState(false)
  const { pathname } = useLocation()
  const { networkEnv, setNetworkEnv, setSelectedChainType } = useWalletContext()
  const evmWallet = useEvmWallet()
  const rootRef = useRef<HTMLDivElement>(null)
  const onGraiSurface = shouldGateGraiNetworks(pathname)
  const onGrsSurface = pathname.startsWith('/grs')
  const onBacktestSurface = pathname.startsWith('/backtest')
  const grsLocksTestnet = onGrsSurface && isGrsTestnetPinned()
  /** Backtest / x402 is mainnet-only — Testnet toggle stays off on this route. */
  const backtestLocksMainnet = onBacktestSurface

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.documentElement.classList.add('dark')
    localStorage.setItem('theme', 'dark')
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const onDocumentClick = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setIsOpen(false)
    }
    document.addEventListener('mousedown', onDocumentClick)
    return () => document.removeEventListener('mousedown', onDocumentClick)
  }, [isOpen])

  const handleNetworkEnvChange = (value: NetworkEnv) => {
    // GRS is Testnet-only until mainnet ships — ignore Mainnet clicks on /grs.
    if (grsLocksTestnet && value === 'mainnet') return
    // Backtest is mainnet-only — ignore Testnet clicks on /backtest.
    if (backtestLocksMainnet && value === 'testnet') return

    // Atomic preference write — chainKind / banners / filters all read `networkEnv`.
    setNetworkEnv(value)

    if (value === 'mainnet') {
      // GRAI mainnet = Arbitrum EVM. Offer a wallet switch when already connected.
      setSelectedChainType('evm')
      const arbitrumId = preferredEvmChainId('arbitrum', 'mainnet')
      if (evmWallet.isConnected && evmWallet.chainId !== arbitrumId) {
        void evmWallet.switchToChainAsync(arbitrumId).catch(() => {
          evmWallet.switchToChain(arbitrumId)
        })
      }
      return
    }

    // Testnet: connected EVM wallet must follow the toggle → Sepolia (never skip for GRAI).
    const sepoliaId = preferredEvmChainId('sepolia', 'testnet')
    if (evmWallet.isConnected) {
      setSelectedChainType('evm')
      if (evmWallet.chainId !== sepoliaId) {
        void evmWallet.switchToChainAsync(sepoliaId).catch(() => {
          evmWallet.switchToChain(sepoliaId)
        })
      }
      return
    }

    // No EVM session: GRAI/Affiliates prefer Solana Devnet; elsewhere keep EVM/Sepolia pref.
    if (onGraiSurface) {
      setSelectedChainType('solana')
      return
    }
    setSelectedChainType('evm')
  }

  return (
    <div
      className={`header-settings${placement === 'footer' ? ' is-footer' : ''}`}
      ref={rootRef}
    >
      <button
        type="button"
        className={`app-footer-logo-onchain${isOpen ? ' is-open' : ''}`}
        onClick={() => setIsOpen((open) => !open)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={isOpen ? 'Close network settings' : 'Network settings'}
      >
        onchain
      </button>

      <div
        className={`header-settings-popover${isOpen ? ' is-open' : ''}`}
        role="dialog"
        aria-label="Settings"
        aria-hidden={!isOpen}
      >
        <div className="header-settings-row header-settings-row--network">
          <SegmentedToggle
            value={networkEnv}
            className="header-settings-segmented--network"
            options={[
              {
                value: 'mainnet',
                icon: <span className="header-settings-segment-text">Mainnet</span>,
                label: grsLocksTestnet ? 'Mainnet (GRS is Testnet-only for now)' : 'Mainnet',
                disabled: grsLocksTestnet,
              },
              {
                value: 'testnet',
                icon: <span className="header-settings-segment-text">Testnet</span>,
                label: backtestLocksMainnet
                  ? 'Testnet (Backtest is Mainnet-only)'
                  : 'Testnet (Solana Devnet / Sepolia)',
                disabled: backtestLocksMainnet,
              },
            ]}
            onChange={handleNetworkEnvChange}
            ariaLabel="Network"
          />
        </div>
      </div>
    </div>
  )
}
