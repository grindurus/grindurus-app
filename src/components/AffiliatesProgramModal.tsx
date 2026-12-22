import { useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { assetUrl } from '../utils/appPaths'
import './HowItWorksModal.css'

interface AffiliatesProgramModalProps {
  isOpen: boolean
  onClose: () => void
}

export function AffiliatesProgramModal({ isOpen, onClose }: AffiliatesProgramModalProps) {
  const backdropDismissArmedRef = useRef(false)

  useEffect(() => {
    if (!isOpen) {
      backdropDismissArmedRef.current = false
      return
    }

    backdropDismissArmedRef.current = false
    const armTimer = window.setTimeout(() => {
      backdropDismissArmedRef.current = true
    }, 300)

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      window.clearTimeout(armTimer)
      window.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [isOpen, onClose])

  const handleBackdropClick = useCallback(
    (event: React.MouseEvent) => {
      if (!backdropDismissArmedRef.current) return
      if (event.target === event.currentTarget) onClose()
    },
    [onClose],
  )

  if (!isOpen) return null

  return createPortal(
    <div className="hiw-modal-backdrop" onClick={handleBackdropClick}>
      <div
        className="hiw-modal affiliates-program-modal"
        id="affiliates-program"
        role="dialog"
        aria-modal="true"
        aria-labelledby="affiliates-terms-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="hiw-modal-header">
          <h2 id="affiliates-terms-title" className="hiw-modal-title">
            Affiliate program
          </h2>
          <button type="button" className="hiw-modal-close" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="hiw-modal-body">
          <div className="affiliates-terms-body" id="affiliates-terms-body">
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
        </div>
      </div>
    </div>,
    document.body,
  )
}
