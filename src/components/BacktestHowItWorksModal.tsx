import { useCallback, useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import './HowItWorksModal.css'
import './BacktestHowItWorksModal.css'

type MachineFocus = 'reels' | 'board' | 'pay' | 'live'

function MiniMachine({ focus }: { focus: MachineFocus }) {
  return (
    <div className={`backtest-hiw-machine is-${focus}`} aria-hidden="true">
      <div className="backtest-hiw-machine-reels">
        <div className="backtest-hiw-machine-reel is-inv">
          <span className="backtest-hiw-machine-tag">INV</span>
          <span className="backtest-hiw-machine-val">3.6k</span>
          <span className="backtest-hiw-machine-val is-dim">1.3</span>
        </div>
        <div className="backtest-hiw-machine-reel is-spot">
          <span className="backtest-hiw-machine-tag">SPOT</span>
          <span className="backtest-hiw-machine-val is-spot">1429</span>
        </div>
        <div className="backtest-hiw-machine-reel is-yield">
          <span className="backtest-hiw-machine-tag">YIELD</span>
          <span className="backtest-hiw-machine-val is-up">+11</span>
          <span className="backtest-hiw-machine-val is-up is-dim">+0.01</span>
        </div>
      </div>
      <div className="backtest-hiw-machine-bar">
        <span>from</span>
        <span className="backtest-hiw-machine-bar-mid">
          {focus === 'live' ? <em>LIVE</em> : '—'}
        </span>
        <span>to</span>
      </div>
      <div className={`backtest-hiw-machine-board${focus === 'board' ? ' is-open' : ''}`}>
        {focus === 'board' ? (
          <>
            <span className="backtest-hiw-chip">FROM</span>
            <span className="backtest-hiw-chip">TO</span>
            <span className="backtest-hiw-chip">BASE</span>
            <span className="backtest-hiw-chip">QUOTE</span>
            <span className="backtest-hiw-chip is-risk">RISK</span>
          </>
        ) : (
          <span className="backtest-hiw-machine-motto">RANDOM FILL</span>
        )}
      </div>
      <div className="backtest-hiw-machine-pay">
        <span className="backtest-hiw-pay-method">x402</span>
        <span className="backtest-hiw-pay-btn">PAY</span>
      </div>
    </div>
  )
}

const STEPS: Array<{ title: string; hint: string; preview: ReactNode }> = [
  {
    title: 'Reels',
    hint: 'Inventory · Spot · Yield',
    preview: <MiniMachine focus="reels" />,
  },
  {
    title: 'Board',
    hint: 'Tap RANDOM FILL → edit dates, stake, risk',
    preview: <MiniMachine focus="board" />,
  },
  {
    title: 'Pay',
    hint: 'x402 or promocode → joins Queue',
    preview: <MiniMachine focus="pay" />,
  },
  {
    title: 'Live',
    hint: 'Bar fills · reels stream · then Results',
    preview: <MiniMachine focus="live" />,
  },
]

const METRICS: Array<{ mark: string; name: string; hint: string; tone?: string }> = [
  { mark: 'INV', name: 'Inventory', hint: 'wallet balances', tone: 'inv' },
  { mark: 'SPOT', name: 'Spot', hint: 'market price', tone: 'spot' },
  { mark: 'YLD', name: 'Yield', hint: 'PnL vs start', tone: 'up' },
  { mark: '⏱', name: 'Time bar', hint: 'from → to · queue id' },
  { mark: '⚡', name: 'Risk', hint: 'low · half · high' },
  { mark: '$', name: 'BID', hint: 'queue priority USDC', tone: 'bid' },
]

type Props = {
  isOpen: boolean
  onClose: () => void
}

export function BacktestHowItWorksModal({ isOpen, onClose }: Props) {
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
    (event: MouseEvent) => {
      if (!backdropDismissArmedRef.current) return
      if (event.target === event.currentTarget) onClose()
    },
    [onClose],
  )

  if (!isOpen) return null

  return createPortal(
    <div className="hiw-modal-backdrop" onClick={handleBackdropClick}>
      <div
        className="hiw-modal backtest-hiw-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="backtest-hiw-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="hiw-modal-header">
          <h2 id="backtest-hiw-title" className="hiw-modal-title">
            How it works
          </h2>
          <button type="button" className="hiw-modal-close" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="hiw-modal-body backtest-hiw-modal-body">
          <ol className="backtest-hiw-steps">
            {STEPS.map((step, index) => (
              <li key={step.title} className="backtest-hiw-step">
                <div className="backtest-hiw-step-art">{step.preview}</div>
                <div className="backtest-hiw-step-copy">
                  <div className="backtest-hiw-step-heading">
                    <span className="backtest-hiw-step-index">{index + 1}</span>
                    <span className="backtest-hiw-step-title">{step.title}</span>
                  </div>
                  <span className="backtest-hiw-step-body">{step.hint}</span>
                </div>
              </li>
            ))}
          </ol>

          <section className="backtest-hiw-metrics" aria-label="Metrics">
            <div className="backtest-hiw-metrics-grid">
              {METRICS.map((metric) => (
                <div key={metric.name} className="backtest-hiw-metric">
                  <span
                    className={`backtest-hiw-metric-mark${metric.tone ? ` is-${metric.tone}` : ''}`}
                  >
                    {metric.mark}
                  </span>
                  <span className="backtest-hiw-metric-text">
                    <strong>{metric.name}</strong>
                    <span>{metric.hint}</span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  )
}
