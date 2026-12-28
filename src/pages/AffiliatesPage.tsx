import { useCallback, useEffect, useMemo, useState } from 'react'
import { zeroAddress } from 'viem'
import {
  getDefaultGraiSolanaCluster,
  listConfiguredEvmChains,
  resolveGraiEvmConfig,
} from '../grai/deployments'
import { useGraiDeployment } from '../grai/GraiDeploymentProvider'
import { graiAbi } from '../grai/evm/abi'
import { createGraiEvmPublicClient, resolveGraiContractAddress } from '../grai/evm/client'
import { GRAI_DECIMALS_EVM } from '../grai/evm/constants'
import { fetchGraiProtocol } from '../grai/fetchGraiProtocol'
import { GRAI_DECIMALS } from '../grai/tokenomics'
import { AffiliatesProgramModal } from '../components/AffiliatesProgramModal'
import { GraiCaNetworkSelect } from '../components/grai/GraiCaNetworkSelect'
import { GraiReferralTree } from '../components/grai/GraiReferralTree'
import { GraiActionConnectWalletButton } from '../components/grai/GraiWalletAction'
import { MINT_ASSET_SOLSCAN_ICON } from '../components/grai/graiPageIcons'
import { useActiveWallet } from '../wallets/useActiveWallet'
import { useEvmWallet } from '../wallets/useEvmWallet'
import { useSolanaWallet } from '../wallets/useSolanaWallet'
import { useWalletContext } from '../wallets/AppWalletProvider'
import { toAppPath } from '../utils/appPaths'
import { readAffiliatesSectionFromHash, type AffiliatesSection } from '../utils/affiliatesNavigation'
import './GraiPage.css'
import './AffiliatesPage.css'

function firstAddress(...candidates: Array<string | null | undefined>) {
  for (const value of candidates) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return null
}

function AffiliatesPage() {
  const {
    chainKind,
    evm: connectedEvm,
    connection,
    solana,
    solanaCluster,
    explorerAccountUrl,
  } = useGraiDeployment()
  const { networkEnv, evmChain } = useWalletContext()
  const activeWallet = useActiveWallet()
  const solanaWallet = useSolanaWallet()
  const evmWallet = useEvmWallet()
  const configuredEvmChains = useMemo(() => listConfiguredEvmChains(), [])
  const contextChainId =
    evmChain === 'ethereum' ? 1 : evmChain === 'arbitrum' ? 42161 : evmChain === 'sepolia' ? 11155111 : 8453
  const evmProtocol =
    connectedEvm ??
    (chainKind === 'evm' ? resolveGraiEvmConfig(contextChainId) : null) ??
    configuredEvmChains[0] ??
    null
  const walletAddress = firstAddress(
    chainKind === 'solana' ? solanaWallet.address : null,
    chainKind === 'evm' ? evmWallet.address : null,
    evmWallet.address,
    solanaWallet.address,
    activeWallet.address,
  )
  const graiDecimals = chainKind === 'evm' ? GRAI_DECIMALS_EVM : GRAI_DECIMALS
  const [copied, setCopied] = useState(false)
  const [programOpen, setProgramOpen] = useState(() => readAffiliatesSectionFromHash() === 'program')
  const [treasuryCa, setTreasuryCa] = useState<string | null>(null)

  const openAffiliateProgram = () => {
    setProgramOpen(true)
  }

  const closeAffiliateProgram = useCallback(() => {
    setProgramOpen(false)
  }, [])

  const networkChainId =
    chainKind === 'evm'
      ? (evmWallet.isConnected && evmWallet.chainId ? evmWallet.chainId : evmProtocol?.chainId ?? contextChainId)
      : null
  const networkSolanaCluster =
    chainKind === 'solana' ? (solanaCluster ?? getDefaultGraiSolanaCluster()) : null

  useEffect(() => {
    const applySection = (section: AffiliatesSection) => {
      if (section === 'program') setProgramOpen(true)
    }
    const onNav = (event: Event) => {
      applySection((event as CustomEvent<AffiliatesSection>).detail)
    }
    const onHash = () => {
      const section = readAffiliatesSectionFromHash()
      if (section) applySection(section)
    }
    onHash()
    window.addEventListener('affiliates-section-nav', onNav)
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('affiliates-section-nav', onNav)
      window.removeEventListener('hashchange', onHash)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        if (chainKind === 'evm' && evmProtocol?.protocolAddress) {
          const client = createGraiEvmPublicClient(evmProtocol)
          const address = await client.readContract({
            address: resolveGraiContractAddress(evmProtocol),
            abi: graiAbi,
            functionName: 'treasury',
          })
          if (!cancelled) {
            setTreasuryCa(
              address && address !== zeroAddress ? address : null,
            )
          }
          return
        }
        if (chainKind === 'solana' && connection && solana) {
          const protocol = await fetchGraiProtocol(connection, solana.graiMint)
          if (!cancelled) setTreasuryCa(protocol.beneficiar.toBase58())
          return
        }
        if (!cancelled) setTreasuryCa(null)
      } catch {
        if (!cancelled) setTreasuryCa(null)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [chainKind, connection, evmProtocol, solana])

  const treasuryHref = treasuryCa ? explorerAccountUrl(treasuryCa) : null

  const graiBase = `${window.location.origin}${toAppPath('/grai')}`
  const referralHref = walletAddress
    ? `${graiBase}?ref=${encodeURIComponent(walletAddress)}`
    : `${graiBase}?ref=`

  async function copyReferralLink() {
    if (!referralHref) return
    try {
      await navigator.clipboard.writeText(referralHref)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="grai-page affiliates-page">
      {networkEnv === 'testnet' && (evmWallet.isConnected || solanaWallet.isConnected) ? (
        <p className="grai-page-dev-banner" role="status">
          TESTNET DEVELOPMENT
        </p>
      ) : null}
      <div className="grai-content-row">
        <div className="affiliates-intro" id="affiliates-link">
          <div className="grai-page-subtitle-wrap affiliates-intro-head">
            <button
              type="button"
              className="grai-page-how-it-works-hint"
              onClick={openAffiliateProgram}
              aria-haspopup="dialog"
              aria-expanded={programOpen}
              aria-controls="affiliates-program"
            >
              how affiliate program works
            </button>
            <h1 className="grai-page-title affiliates-intro-title">
              {walletAddress ? 'Your referral link' : 'Connect wallet to generate referral link'}
            </h1>
          </div>
          <div className="affiliates-ref-link-wrap">
            <a
              className="affiliates-ref-link"
              href={referralHref}
              onClick={(e) => {
                e.preventDefault()
                void copyReferralLink()
              }}
              title="Click to copy referral link"
            >
              {referralHref}
            </a>
            {copied ? (
              <span className="affiliates-ref-copied" aria-live="polite">
                Copied!
              </span>
            ) : null}
          </div>
          {walletAddress ? (
            <div className="affiliates-link-row">
              <button type="button" className="grai-mint-btn" onClick={() => void copyReferralLink()}>
                {copied ? 'Copied!' : 'Copy Referral Link'}
              </button>
            </div>
          ) : (
            <div className="affiliates-link-row">
              <GraiActionConnectWalletButton />
            </div>
          )}
          <p className="affiliates-copy">
            Your Web3 wallet address is the ref ID. Earn up to <span className="affiliates-copy-accent">5% revenue share</span>.
          </p>
        </div>
      </div>

      <AffiliatesProgramModal isOpen={programOpen} onClose={closeAffiliateProgram} />

      <div id="affiliates-dashboard">
      <GraiReferralTree
        evmProtocol={chainKind === 'evm' ? evmProtocol : null}
        solana={chainKind === 'solana' ? solana : null}
        connection={chainKind === 'solana' ? connection : null}
        highlightAddress={walletAddress}
        graiDecimals={graiDecimals}
      />
      </div>

      <div className="grai-page-ca-bar">
        <GraiCaNetworkSelect
          chainKind={chainKind}
          chainId={networkChainId}
          solanaCluster={networkSolanaCluster}
          ariaLabel="Select Treasury network"
        />
        <p className="grai-page-ca grai-page-ca-inline">
          <span className="grai-page-ca-label">Treasury CA:</span>{' '}
          {treasuryCa ? (
            treasuryHref ? (
              <a
                href={treasuryHref}
                target="_blank"
                rel="noreferrer"
                className="grai-page-ca-link"
                title={treasuryCa}
              >
                <span className="grai-page-ca-link-text">{treasuryCa}</span>
                <span className="grai-page-ca-link-icon" aria-hidden="true">
                  {MINT_ASSET_SOLSCAN_ICON}
                </span>
              </a>
            ) : (
              <span className="grai-page-ca-link-text" title={treasuryCa}>
                {treasuryCa}
              </span>
            )
          ) : (
            <span className="grai-page-ca-missing">—</span>
          )}
        </p>
      </div>
    </div>
  )
}

export default AffiliatesPage
