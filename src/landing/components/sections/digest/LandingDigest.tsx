import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  APP_AFFILIATE,
  APP_BACKTEST,
  APP_EXIT_LIQUIDATION,
  APP_EXIT_SWAP,
  APP_EXIT_VOTE,
  APP_HOME,
} from '@landing/config'
import { TEAM } from '@landing/constants/team'
import { INTEGRATED_PARTNERS } from '@landing/constants/partners'
import { Button } from '@landing/components/ui/Button'
import logo from '@landing/assets/logo.png'
import ethSvg from '@landing/assets/token-eth.svg'
import solSvg from '@landing/assets/token-sol.svg'
import btcSvg from '@landing/assets/token-btc.svg'
import usdcSvg from '@landing/assets/token-usdc.svg'
import usdtSvg from '@landing/assets/token-usdt.svg'
import uniSvg from '@landing/assets/token-uni.svg'
import aaveSvg from '@landing/assets/token-aave.svg'
import polSvg from '@landing/assets/token-pol.svg'
import hypeSvg from '@landing/assets/token-hyperliquid.svg'
import { LandingDigestStats } from './LandingDigestStats'
import './LandingDigest.css'

const TOKENS = [
  { symbol: 'ETH', src: ethSvg },
  { symbol: 'SOL', src: solSvg },
  { symbol: 'BTC', src: btcSvg },
  { symbol: 'USDC', src: usdcSvg },
] as const

const YIELD_ORBIT = [
  { symbol: 'ETH', src: ethSvg },
  { symbol: 'USDT', src: usdtSvg },
  { symbol: 'SOL', src: solSvg },
  { symbol: 'AAVE', src: aaveSvg },
  { symbol: 'BTC', src: btcSvg },
  { symbol: 'UNI', src: uniSvg },
  { symbol: 'USDC', src: usdcSvg },
  { symbol: 'POL', src: polSvg },
] as const

const YIELD_CORE = [
  { symbol: 'HYPE', src: hypeSvg },
  { symbol: 'USDC', src: usdcSvg },
  { symbol: 'ETH', src: ethSvg },
  { symbol: 'BTC', src: btcSvg },
] as const

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  )
}

const EXITS = [
  {
    title: 'Swap',
    points: [
      <>
        Sell{' '}
        <img className="landing-digest__inline-logo" src={logo} alt="" />
        {' '}GRAI on the market
      </>,
      'You receive any asset from market',
    ],
    href: APP_EXIT_SWAP,
    cta: 'Open Swap',
    level: 'easy',
  },
  {
    title: 'Vote',
    points: [
      <>
        Vote{' '}
        <img className="landing-digest__inline-logo" src={logo} alt="" />
        {' '}GRAI for liquidation
      </>,
      <>
        You might receive bribe in{' '}
        <span className="landing-digest__nowrap">
          <img className="landing-digest__inline-logo" src={usdcSvg} alt="" />
          {' '}USDC
        </span>
      </>,
    ],
    href: APP_EXIT_VOTE,
    cta: 'Open Vote',
    level: 'medium',
  },
  {
    title: 'Liquidation Ceremony',
    points: [
      '2/3 GRAI supply for quorum.',
      'Grinders idle for period.',
      'You redeem the fund share',
    ],
    href: APP_EXIT_LIQUIDATION,
    cta: 'Open Liquidation',
    level: 'hard',
    note: 'governance',
  },
] as const

export function LandingDigest() {
  const founder = TEAM[0]

  return (
    <div className="landing-digest">
      <section className="landing-digest__hero">
        <h1>Onchain Hedge Fund</h1>
        <p className="landing-digest__tagline">Turning Market Volatility into Indexed Yield</p>

        <LandingDigestStats />

        <div className="landing-digest__hero-actions">
          <Button href={APP_HOME} size="md" viewTransition>
            Open App
          </Button>
        </div>

        <div className="landing-digest__flow">
        <h2>How it works</h2>
        <ol className="landing-digest__pipe" aria-label="Money flow">
          <li>
            <span className="landing-digest__pipe-num" aria-hidden="true">1</span>
            <span className="landing-digest__pipe-slot">
              <span className="landing-digest__pipe-visual landing-digest__pipe-visual--tokens">
                {TOKENS.map((token) => (
                  <img key={token.symbol} src={token.src} alt={token.symbol} />
                ))}
              </span>
            </span>
            <span>Assets</span>
            <span className="landing-digest__pipe-caption">You deposit</span>
          </li>
          <li className="landing-digest__pipe-arrow" aria-hidden="true">→</li>
          <li>
            <span className="landing-digest__pipe-num" aria-hidden="true">2</span>
            <span className="landing-digest__pipe-slot">
              <span className="landing-digest__pipe-visual landing-digest__pipe-visual--orbit">
                <span className="landing-digest__orbit" aria-hidden="true">
                  {TOKENS.map((token, index) => (
                    <span
                      key={token.symbol}
                      className="landing-digest__orbit-arm"
                      style={{ ['--orbit-i' as string]: String(index) }}
                    >
                      <img src={token.src} alt="" />
                    </span>
                  ))}
                </span>
                <img src={logo} alt="" />
              </span>
            </span>
            <span>GRAI</span>
            <span className="landing-digest__pipe-caption">You Receive Fund Share</span>
          </li>
          <li className="landing-digest__pipe-arrow" aria-hidden="true">→</li>
          <li>
            <span className="landing-digest__pipe-num" aria-hidden="true">3</span>
            <span className="landing-digest__pipe-slot">
              <span className="landing-digest__pipe-visual landing-digest__pipe-visual--orbit landing-digest__pipe-visual--swarm" aria-hidden="true">
                <span
                  className="landing-digest__orbit landing-digest__orbit--swarm"
                  style={{ ['--orbit-step' as string]: '45deg' }}
                >
                  {YIELD_ORBIT.map((token, index) => (
                    <span
                      key={token.symbol}
                      className="landing-digest__orbit-arm"
                      style={{ ['--orbit-i' as string]: String(index) }}
                    >
                      <img src={token.src} alt="" />
                    </span>
                  ))}
                </span>
                <span className="landing-digest__orbit landing-digest__orbit--core">
                  {YIELD_CORE.map((token, index) => (
                    <span
                      key={token.symbol}
                      className="landing-digest__orbit-arm"
                      style={{ ['--orbit-i' as string]: String(index) }}
                    >
                      <img src={token.src} alt="" />
                    </span>
                  ))}
                </span>
              </span>
            </span>
            <span>Indexed Yield</span>
            <span className="landing-digest__pipe-caption">Claim Your Indexed Yield</span>
          </li>
        </ol>
        </div>

        <div className="landing-digest__integrated">
          <h2>Integrated With</h2>
          <ul className="landing-digest__partners">
            {INTEGRATED_PARTNERS.map((partner) => (
              <li key={partner.id}>
                <a href={partner.href} target="_blank" rel="noopener noreferrer">
                  <img src={partner.img} alt="" />
                  <span>{partner.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="landing-digest__section landing-digest__check">
        <span className="landing-digest__card-icon">
          <Icon>
            <path d="M4 19V5" />
            <path d="M4 19h16" />
            <path d="m7 14 4-4 3 3 5-6" />
          </Icon>
        </span>
        <div>
          <h2>Verifiable Yield</h2>
          <p>
            Check the performance on selected trading pair and virtual amounts. 1 day = 1{' '}
            <img className="landing-digest__inline-logo" src={usdcSvg} alt="" />
            {' '}USDC
          </p>
        </div>
        <Button href={APP_BACKTEST} size="md">
          Launch Backtest
        </Button>
      </section>

      <section className="landing-digest__section">
        <h2>Exit Options</h2>
        <div className="landing-digest__cards">
          {EXITS.map((exit, index) => (
            <article key={exit.title}>
              <span className="landing-digest__card-num" aria-hidden="true">{index + 1}</span>
              <h3>{exit.title}</h3>
              <span className={`landing-digest__card-level landing-digest__card-level--${exit.level}`}>{exit.level}</span>
              <ul className="landing-digest__card-points">
                {exit.points.map((point, pointIndex) => (
                  <li key={pointIndex}>{point}</li>
                ))}
              </ul>
              <span className="landing-digest__card-action">
                <Link to={exit.href}>{exit.cta}</Link>
                {'note' in exit ? <span className="landing-digest__card-note">{exit.note}</span> : null}
              </span>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-digest__section">
        <h2>Participation</h2>
        <div className="landing-digest__cards">
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">1</span>
            <h3>Invest</h3>
            <p>
              Deposit into{' '}
              <img className="landing-digest__inline-logo" src={logo} alt="" />
              {' '}GRAI and lock{' '}
              <img className="landing-digest__inline-logo" src={logo} alt="" />
              {' '}GRAI
            </p>
            <Link to={APP_HOME}>Enter Pool</Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">2</span>
            <h3>Bribe</h3>
            <p>
              Buy{' '}
              <img className="landing-digest__inline-logo" src={logo} alt="" />
              {' '}GRAI directly from voters
            </p>
            <Link to={APP_EXIT_VOTE}>Open Bribe</Link>
          </article>
          <article>
            <span className="landing-digest__card-num" aria-hidden="true">3</span>
            <h3>Affiliate</h3>
            <p>Earn up to <span className="landing-digest__accent">5%</span> revenue share</p>
            <Link to={APP_AFFILIATE}>Become Affiliate</Link>
          </article>
        </div>
      </section>

      <div className="landing-digest__hero-actions landing-digest__hero-actions--close">
        <Button href={APP_HOME} size="md" viewTransition>
          Open App
        </Button>
      </div>

      <section className="landing-digest__close">
        <p className="landing-digest__risk">
          <span>
            Yield depends on market price volatility{' '}
            <span className="landing-digest__sigma" aria-label="sigma">σ</span>
            {' '}and Grinders risks mitigation framework.
          </span>
          <span>
            <img className="landing-digest__inline-logo" src={logo} alt="" />
            {' '}GRAI is part of Onchain Hedge Fund infrastructure.{' '}
            <Link to="/risk">Risk Disclosure</Link>
          </span>
        </p>
        {founder ? (
          <div className="landing-digest__team">
            <img src={founder.photo} alt={founder.fullname} />
            <span>
              {founder.fullname}
              <small>{founder.role}</small>
            </span>
            <span className="landing-digest__team-links">
              <a
                href={founder.linkedin}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${founder.fullname} on LinkedIn`}
                title="LinkedIn"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zM7.12 20.45H3.56V9h3.56v11.45zM22.23 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z" />
                </svg>
              </a>
              {founder.email ? (
                <a href={`mailto:${founder.email}`} aria-label={`Email ${founder.fullname}`} title={founder.email}>
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <path d="M1.5 8.67v8.58A2.25 2.25 0 0 0 3.75 19.5h16.5a2.25 2.25 0 0 0 2.25-2.25V8.67l-8.78 5.59a2.25 2.25 0 0 1-2.44 0L1.5 8.67z" />
                    <path d="M22.5 6.91V6.75a2.25 2.25 0 0 0-2.25-2.25H3.75A2.25 2.25 0 0 0 1.5 6.75v.16l9.29 5.92a.75.75 0 0 0 .81 0L22.5 6.91z" />
                  </svg>
                </a>
              ) : null}
            </span>
          </div>
        ) : null}
      </section>
    </div>
  )
}
