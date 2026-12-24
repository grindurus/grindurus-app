import { FormEvent, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Header from '@landing/components/layout/Header'
import { APP_BACKTEST, APP_HOME } from '@landing/config'
import { INTEGRATED_PARTNERS } from '@landing/constants/partners'
import { TEAM } from '@landing/constants/team'
import '@landing/landing.css'
import './B2b2cPage.css'

const CONTACT = TEAM[0]?.email ?? 'info@grindurus.xyz'
const FORM_ENDPOINT = `https://formsubmit.co/ajax/${CONTACT}`
const founder = TEAM[0]

const STACK = [
  { id: 'ethereum', name: 'Ethereum' },
  { id: 'arbitrum', name: 'Arbitrum' },
  { id: 'binance', name: 'BNB Chain' },
  { id: 'solana', name: 'Solana' },
  { id: 'cow', name: 'CoW Protocol' },
  { id: 'lifi', name: 'LI.FI' },
] as const

const AUDIENCE = [
  {
    title: 'Fund',
    body: 'Run the Grinder engine on your chosen trading pairs, chains, and risk parameters in a dedicated book.',
  },
  {
    title: 'DAO Treasury',
    body: 'Put treasury inventory to work through automated volatility execution, isolated from the public GRAI pool.',
  },
  {
    title: 'Family Office',
    body: 'Operate a private portfolio on automated execution software while retaining full custody and control.',
  },
] as const

const OFFER = [
  {
    num: '01',
    title: 'Asset & Risk Controls',
    body: 'Configure supported trading pairs, chains, position limits, and execution parameters around your mandate.',
  },
  {
    num: '02',
    title: 'Non-Custodial Execution',
    body: 'GrindURUS never holds client funds in a company wallet. Automation operates strictly within scoped execution permissions without withdrawal rights.',
  },
  {
    num: '03',
    title: 'Emergency Stop & Exit',
    body: 'Pause automated execution at any time and redeem or move assets directly from your dedicated instance.',
  },
  {
    num: '04',
    title: 'Monitoring & Reporting',
    body: 'Track trades, inventory changes, PnL, realized drawdown, and model-vs-live reconciliation in a clear reporting flow.',
  },
] as const

const VENUE_LINKS = [
  {
    title: 'Onchain venue',
    body: 'Connects through a smart contract.',
  },
  {
    title: 'CEX venue',
    body: 'Connects through a subaccount.',
  },
  {
    title: 'Broker venue',
    body: 'Connects through a subaccount.',
  },
] as const

const STEPS = [
  {
    num: '01',
    title: 'Mandate Call',
    body: 'Align on target pairs, chains, inventory size, and risk constraints.',
  },
  {
    num: '02',
    title: 'Backtest & Scope',
    body: 'Review historical simulations on your target pairs, including drawdown behavior and fee assumptions.',
  },
  {
    num: '03',
    title: 'Dedicated Deployment',
    body: 'Launch an isolated, non-custodial instance configured strictly for your fund, treasury, or family office.',
  },
  {
    num: '04',
    title: 'Monitoring & Reporting',
    body: 'Run live execution with ongoing telemetry, periodic reporting, and direct founder support.',
  },
] as const

type FormStatus = 'idle' | 'sending' | 'sent' | 'error'

function scrollToRequest() {
  const target = document.getElementById('request-access')
  if (!target) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

export default function B2b2cPage() {
  const [status, setStatus] = useState<FormStatus>('idle')
  const stack = STACK.map((item) => {
    const partner = INTEGRATED_PARTNERS.find((entry) => entry.id === item.id)
    return { ...item, img: partner?.img ?? '', href: partner?.href ?? '#' }
  })

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest('a[href="#request-access"]')
      if (!link) return
      event.preventDefault()
      scrollToRequest()
      window.history.replaceState(null, '', '#request-access')
    }
    document.addEventListener('click', onClick)
    if (window.location.hash === '#request-access') scrollToRequest()
    return () => document.removeEventListener('click', onClick)
  }, [])

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    if (String(data.get('_honey') ?? '').trim()) return

    setStatus('sending')
    try {
      const response = await fetch(FORM_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          name: String(data.get('name') ?? '').trim(),
          organization: String(data.get('organization') ?? '').trim(),
          email: String(data.get('email') ?? '').trim(),
          mandate: String(data.get('mandate') ?? '').trim(),
          message: String(data.get('message') ?? '').trim(),
          _subject: 'Private Infrastructure request',
          _template: 'table',
          _captcha: 'false',
          _url: window.location.href,
        }),
      })
      const payload = (await response.json()) as { success?: string | boolean }
      if (String(payload.success) !== 'true') {
        setStatus('error')
        return
      }
      form.reset()
      setStatus('sent')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div className="landing-root landing-root--digest flex flex-col flex-1 bg-black">
      <Header variant="b2b" />
      <div className="flex-1 relative bg-black">
        <article className="b2b2c-page">
          <p className="b2b2c-page__kicker">PRIVATE DEPLOYMENTS · FOR FUNDS & TREASURIES</p>
          <h1>Private Infrastructure</h1>
          <p className="b2b2c-page__lead">
            Deploy a dedicated, non-custodial instance of the Grinder volatility execution engine for
            your fund, DAO treasury, or family office.
          </p>
          <ul className="b2b2c-page__pills">
            <li>Same engine behind GRAI</li>
            <li>No public pool</li>
            <li>No governance votes</li>
          </ul>
          <div className="b2b2c-page__hero-actions">
            <a className="b2b2c-page__cta" href="#request-access">
              Request Access →
            </a>
            <Link className="b2b2c-page__quiet" to="/">
              View Public Benchmark (GRAI) →
            </Link>
          </div>

          <section>
            <h2>Who It Is For</h2>
            <div className="b2b2c-page__grid b2b2c-page__grid--3">
              {AUDIENCE.map((item) => (
                <div key={item.title} className="b2b2c-page__card">
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h2>What You Get</h2>
            <div className="b2b2c-page__grid b2b2c-page__grid--2">
              {OFFER.map((item) => (
                <div key={item.title} className="b2b2c-page__card">
                  <span className="b2b2c-page__card-num">{item.num}</span>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h2>Supported Infrastructure</h2>
            <ul className="b2b2c-page__stack">
              {stack.map((item) => (
                <li key={item.id}>
                  <a href={item.href} target="_blank" rel="noopener noreferrer">
                    <img src={item.img} alt="" />
                    <span>{item.name}</span>
                  </a>
                </li>
              ))}
            </ul>
            <div className="b2b2c-page__grid b2b2c-page__grid--3">
              {VENUE_LINKS.map((item) => (
                <div key={item.title} className="b2b2c-page__card">
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </div>
              ))}
            </div>
            <p className="b2b2c-page__note">
              Deployment scope, supported venues, and contract test coverage are reviewed during
              technical onboarding. The stack can be extended to other infrastructure.
            </p>
          </section>

          <section>
            <h2>How Onboarding Works</h2>
            <ol className="b2b2c-page__steps">
              {STEPS.map((step) => (
                <li key={step.num} className="b2b2c-page__card">
                  <span>{step.num}</span>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </section>

          <section>
            <h2>Public Benchmark and Private Instance</h2>
            <p>
              GRAI is the public part of the Onchain Hedge Fund infrastructure. A private instance
              runs the same Grinder execution engine in a separate, isolated book for your
              organization—outside the public pool and governance votes.
            </p>
            <p className="b2b2c-page__inline-links">
              <Link to={APP_HOME}>Inspect GRAI →</Link>
              <Link to={APP_BACKTEST}>Run Backtest →</Link>
            </p>
            <p className="b2b2c-page__disclaimer">
              Yield depends on market price volatility{' '}
              <span className="b2b2c-page__sigma" aria-label="sigma">σ</span>
              {' '}and the Grinders' risk mitigation framework. Indicative figures and backtests
              describe the public product and are not a promise of return on a private deployment.{' '}
              <Link to="/risk">Risk Disclosure</Link>
            </p>
          </section>

          {founder ? (
            <section className="b2b2c-page__founder">
              <div className="b2b2c-page__team">
                <img src={founder.photo} alt={founder.fullname} />
                <span>
                  {founder.fullname}
                  <small>Founder, PhD Candidate in Applied Mathematics & Cryptography</small>
                </span>
                <span className="b2b2c-page__team-links">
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
              <p>Direct engineering and quantitative onboarding for every private deployment.</p>
            </section>
          ) : null}

          <section id="request-access" className="b2b2c-page__request">
            <h2>Request Access</h2>
            <p>
              Share the pairs, chains, and approximate scope you want to run. We typically reply
              within 1–2 business days — or email{' '}
              <a href={`mailto:${CONTACT}`}>{CONTACT}</a> directly.
            </p>
            <p className="b2b2c-page__commercial">
              Commercial model: Scoped per deployment based on chains, pairs, and reporting
              requirements. Fixed monthly software fee — no custody and no deposit fee.
            </p>
            <form className="b2b2c-page__form" onSubmit={onSubmit}>
              <label className="b2b2c-page__honey" aria-hidden="true">
                Company website
                <input type="text" name="_honey" tabIndex={-1} autoComplete="off" />
              </label>
              <label>
                Name
                <input name="name" type="text" autoComplete="name" placeholder="Your name" required />
              </label>
              <label>
                Organization
                <input name="organization" type="text" autoComplete="organization" placeholder="Organization name" required />
              </label>
              <label>
                Work email
                <input name="email" type="email" autoComplete="email" placeholder="name@organization.com" required />
              </label>
              <label>
                Mandate
                <select name="mandate" defaultValue="Fund" required>
                  <option>Fund</option>
                  <option>DAO treasury</option>
                  <option>Family office</option>
                  <option>Other</option>
                </select>
              </label>
              <label className="b2b2c-page__form-wide">
                Target pairs, chains, and goals
                <textarea name="message" rows={5} placeholder="Pairs, chains, inventory size, and goals" required />
              </label>
              <button type="submit" disabled={status === 'sending'}>
                {status === 'sending' ? 'Sending…' : 'Send Request'}
              </button>
              {status === 'sent' ? (
                <p className="b2b2c-page__form-status" role="status">
                  Request sent. We reply to the email you entered.
                </p>
              ) : null}
              {status === 'error' ? (
                <p className="b2b2c-page__form-status is-error" role="alert">
                  The request did not send. Write to{' '}
                  <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
                </p>
              ) : null}
            </form>
          </section>
        </article>
      </div>
    </div>
  )
}
