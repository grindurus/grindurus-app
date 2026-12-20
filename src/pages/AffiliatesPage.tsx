import { useEffect, useMemo, useState } from 'react'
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
import { GraiCaNetworkSelect } from '../components/grai/GraiCaNetworkSelect'
import { GraiReferralTree } from '../components/grai/GraiReferralTree'
import { GraiActionConnectWalletButton } from '../components/grai/GraiWalletAction'
import { MINT_ASSET_SOLSCAN_ICON } from '../components/grai/graiPageIcons'
import { useActiveWallet } from '../wallets/useActiveWallet'
import { useEvmWallet } from '../wallets/useEvmWallet'
import { useSolanaWallet } from '../wallets/useSolanaWallet'
import { useWalletContext } from '../wallets/AppWalletProvider'
import { assetUrl, toAppPath } from '../utils/appPaths'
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
  const [termsCollapsed, setTermsCollapsed] = useState(false)
  const [treasuryCa, setTreasuryCa] = useState<string | null>(null)

  const networkChainId =
    chainKind === 'evm'
      ? (evmWallet.isConnected && evmWallet.chainId ? evmWallet.chainId : evmProtocol?.chainId ?? contextChainId)
      : null
  const networkSolanaCluster =
    chainKind === 'solana' ? (solanaCluster ?? getDefaultGraiSolanaCluster()) : null

  useEffect(() => {
    const applySection = (section: AffiliatesSection) => {
      if (section === 'program') setTermsCollapsed(false)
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
          <h1 className="grai-page-title affiliates-intro-title">
            {walletAddress ? 'Your referral link' : 'Connect wallet to generate referral link'}
          </h1>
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
            Your Web3 wallet address is the ref ID. Earn a <span className="affiliates-copy-accent">revenue share</span>.
          </p>
        </div>
      </div>

      <section
        className={`affiliates-terms${termsCollapsed ? ' is-collapsed' : ''}`}
        id="affiliates-program"
        aria-labelledby="affiliates-terms-title"
      >
        <h3 id="affiliates-terms-title" className="grai-referral-dash-title affiliates-terms-title">
          <button
            type="button"
            className={`grai-referral-dash-collapse${termsCollapsed ? ' is-collapsed' : ''}`}
            onClick={() => setTermsCollapsed((collapsed) => !collapsed)}
            aria-expanded={!termsCollapsed}
            aria-controls="affiliates-terms-body"
            aria-label={termsCollapsed ? 'Show affiliate program' : 'Hide affiliate program'}
          >
            <svg
              className="grai-donut-legend-toggle-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
          Affiliate program
        </h3>
        <div
          className="affiliates-terms-body"
          id="affiliates-terms-body"
          hidden={termsCollapsed}
        >
          <ul className="affiliates-terms-pills" aria-label="Program basics">
            <li>Onchain</li>
            <li>No signup</li>
            <li>Wallet address is the referral ID</li>
          </ul>

          <ol className="affiliates-flow" aria-label="How affiliate revenue works">
            <li className="affiliates-flow-step">
              <span className="affiliates-flow-index">1</span>
              <strong>Share the link</strong>
              <code className="affiliates-terms-code">/grai?ref=&lt;your wallet address&gt;</code>
              <span>Binds on their first deposit</span>
            </li>
            <li className="affiliates-flow-step">
              <span className="affiliates-flow-index">2</span>
              <strong>Your referral claims dividends</strong>
              <span>Each claim releases the affiliate share</span>
            </li>
            <li className="affiliates-flow-step">
              <span className="affiliates-flow-index">3</span>
              <strong>Treasury pays L1 and L2</strong>
              <span>In the claimed asset. No forms, no approval</span>
            </li>
          </ol>

          <div className="affiliates-earn">
            <div className="affiliates-earn-side">
              <div className="affiliates-earn-slice">
                <p className="affiliates-earn-kicker">Affiliates revenue share</p>
                <p className="affiliates-earn-value">
                  5% <span className="affiliates-earn-note">of yield revenue</span>
                </p>
              </div>
              <div className="affiliates-facts">
                <article className="affiliates-fact affiliates-fact-nft">
                  <h4>Tradeable referrer in NFT</h4>
                  <ol className="affiliates-poach-tree" aria-label="How a referrer seat is bought for GRAI">
                    <li>
                      <div className="affiliates-poach-line">
                        <div className="affiliates-poach-node is-old">
                          <strong>1 Old referrer gets yield</strong>
                          <span className="affiliates-poach-child">Referral claims</span>
                        </div>
                      </div>
                    </li>
                    <li>
                      <div className="affiliates-poach-line is-buy">
                        <div className="affiliates-poach-node is-new">
                          <strong>2 Buy the referrer field</strong>
                          <span className="affiliates-poach-child">Referrer field in NFT is yours</span>
                        </div>
                        <span className="affiliates-poach-pay" aria-hidden="true">
                          <span className="affiliates-poach-pay-label">transfer</span>
                          <span className="affiliates-poach-pay-asset">
                            <img
                              src={assetUrl('grai.png')}
                              alt=""
                              width={14}
                              height={14}
                              loading="lazy"
                              decoding="async"
                            />
                            GRAI
                          </span>
                        </span>
                        <div className="affiliates-poach-node is-old">
                          <strong>Old referrer</strong>
                          <span>gets GRAI</span>
                        </div>
                      </div>
                    </li>
                    <li>
                      <div className="affiliates-poach-line">
                        <div className="affiliates-poach-node is-new">
                          <strong>3 New referrer gets yield</strong>
                          <span className="affiliates-poach-child">Referral claims</span>
                        </div>
                      </div>
                    </li>
                  </ol>
                </article>
              </div>
            </div>
            <div className="affiliates-earn-split">
              <p className="affiliates-earn-kicker">100% yield revenue distribution</p>
              <ol className="affiliates-earn-ladder" aria-label="100 percent yield revenue, affiliates get 5, L1 4, L2 1">
                <li className="affiliates-earn-row">
                  <span className="affiliates-earn-row-label">
                    Yield <b>100%</b>
                  </span>
                  <div className="affiliates-earn-bar" aria-hidden="true">
                    <span className="is-muted" style={{ width: '50%' }} />
                    <span className="is-flow" style={{ width: '50%' }} />
                  </div>
                  <span className="affiliates-earn-row-parts">
                    <span>Lockers 50%</span>
                    <span className="is-flow">Treasury 50%</span>
                  </span>
                </li>
                <li className="affiliates-earn-row">
                  <span className="affiliates-earn-row-label">
                    Treasury <b>50%</b>
                  </span>
                  <div className="affiliates-earn-bar" aria-hidden="true">
                    <span className="is-muted" style={{ width: '90%' }} />
                    <span className="is-flow" style={{ width: '10%' }} />
                  </div>
                  <span className="affiliates-earn-row-parts">
                    <span>Protocol 45%</span>
                    <span className="is-flow">Affiliates 5%</span>
                  </span>
                </li>
                <li className="affiliates-earn-row">
                  <span className="affiliates-earn-row-label">
                    Affiliates <b>5%</b>
                  </span>
                  <div className="affiliates-earn-bar" aria-hidden="true">
                    <span className="affiliates-split-l1" />
                    <span className="affiliates-split-l2" />
                  </div>
                  <span className="affiliates-earn-row-parts">
                    <span className="is-l1">L1 4%</span>
                    <span className="is-l2">L2 1%</span>
                  </span>
                </li>
              </ol>
              <div className="affiliates-earn-who">
                <p className="affiliates-earn-kicker">Who is L1 and L2</p>
                <ol className="affiliates-earn-chain">
                  <li>
                    <strong>Your referrer</strong>
                    <span className="is-l2">L2 · +1</span>
                  </li>
                  <li className="is-you">
                    <strong>You</strong>
                    <span className="is-l1">L1 · +4</span>
                  </li>
                  <li>
                    <strong>Your referral</strong>
                    <span>claims 50</span>
                  </li>
                </ol>
              </div>
            </div>
          </div>
        </div>
      </section>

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
