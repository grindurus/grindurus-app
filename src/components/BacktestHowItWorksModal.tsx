import { useCallback, useEffect, useRef, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import stepInputs from '../assets/backtest-hiw/step-1-inputs.svg'
import stepPay from '../assets/backtest-hiw/step-2-pay.svg'
import stepResults from '../assets/backtest-hiw/step-3-results.svg'
import './HowItWorksModal.css'
import './BacktestHowItWorksModal.css'

type HiwHalf = {
  view: string
  alt: string
  ratio: string
}

type HiwStep = {
  title: string
  caption: string
  art: string
  width: number
  height: number
  alt: string
  halves: [HiwHalf, HiwHalf]
}

const STEPS: HiwStep[] = [
  {
    title: 'INPUTS',
    caption: 'Set board, then tune',
    art: stepInputs,
    width: 672,
    height: 360,
    alt: 'Step 1, inputs. Board: FROM and TO pick the history to replay; BASE and QUOTE are the starting ETH and USDT; inventory risk splits the bag into one tranche (high), weighted pieces (half) or equal pieces (low). Tune: ROI per grind 0.40% gives a 29% grind probability, and higher ROI means lower probability; a 30-second loop period means 120 grinds per hour; 99% allowed price drawdown keeps buying down to 1% of strike, on half and low risk only.',
    halves: [
      {
        view: 'hiw1-board',
        ratio: '336 / 360',
        alt: 'Board: FROM and TO dates to replay, starting BASE and QUOTE amounts, and how inventory risk splits the bag.',
      },
      {
        view: 'hiw1-tune',
        ratio: '336 / 360',
        alt: 'Tune: ROI per grind versus grind probability, loop period of 30 seconds equals 120 grinds per hour, and allowed price drawdown down to 1% of strike on half and low risk; high risk has one tranche and no ladder.',
      },
    ],
  },
  {
    title: 'PAY',
    caption: 'Pay, join the queue',
    art: stepPay,
    width: 672,
    height: 272,
    alt: 'Step 2, pay. Choose x402, connect your wallet, then pay with an onchain, gasless transaction. Your job joins the queue, ordered by bid, and its result card appears when it finishes.',
    halves: [
      {
        view: 'hiw2-pay',
        ratio: '336 / 272',
        alt: 'Payment method x402, Connect wallet button, onchain gasless transaction.',
      },
      {
        view: 'hiw2-queue',
        ratio: '336 / 272',
        alt: 'Queue ordered by bid; your job enters at its bid position; results appear when finished.',
      },
    ],
  },
  {
    title: 'RESULTS',
    caption: 'Read your history card',
    art: stepResults,
    width: 672,
    height: 320,
    alt: 'Step 3, results. A history card repeats your setup (dates, period, start bag, risk and tune) and shows the outcome: end balance of ETH and USDT with the dollar value underneath, and PnL per asset.',
    halves: [
      {
        view: 'hiw3-card',
        ratio: '336 / 320',
        alt: 'History card with dates, period, start bag, risk, tune and the end balance and PnL table.',
      },
      {
        view: 'hiw3-outcome',
        ratio: '336 / 320',
        alt: 'Zoomed outcome: end balance per asset with its dollar value underneath, and PnL per asset.',
      },
    ],
  },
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
                <div className="backtest-hiw-step-heading">
                  <span className="backtest-hiw-step-index">{index + 1}</span>
                  <span className="backtest-hiw-step-title">{step.title}</span>
                  <span className="backtest-hiw-step-body">{step.caption}</span>
                </div>
                <img
                  className="backtest-hiw-art"
                  src={step.art}
                  width={step.width}
                  height={step.height}
                  alt={step.alt}
                />
                <div className="backtest-hiw-halves">
                  {step.halves.map((half) => (
                    <img
                      key={half.view}
                      className="backtest-hiw-half"
                      src={`${step.art}#${half.view}`}
                      alt={half.alt}
                      style={{ aspectRatio: half.ratio }}
                    />
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>,
    document.body,
  )
}
