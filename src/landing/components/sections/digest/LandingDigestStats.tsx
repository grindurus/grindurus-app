import { useToreadorGrinderTable } from '../../../../hooks/useToreadorGrinderTable'
import { formatGrinderUsdTotal } from '../../../../grai/formatGrinderUsd'
import { summarizeGrinderTableRows } from '../../../../toreador/grinderTable'
import { grinderArtSeed, grinderNftDataUri } from '@landing/lib/grinderArt'

/** Same modeled band as the GRAI deposit panel and the previous landing plaque. */
const INDICATIVE_APR_RANGE = '5%–83%'
const STAT_GRINDER_SRC = grinderNftDataUri(grinderArtSeed('landing.stats.grinder'))

export function LandingDigestStats() {
  const { rows, summary, isBootstrapped, isLive, isToreadorUnavailable } = useToreadorGrinderTable()
  const fromRows = summarizeGrinderTableRows(rows)
  const active = fromRows.activeGrinders
  const total = fromRows.totalGrinders
  const tvl = summary.totalValueLocked || fromRows.totalValueLocked

  const pending = !isBootstrapped
  const missing = isToreadorUnavailable

  const grindersValue = pending ? '…' : missing ? '—' : `${active}/${total}`
  const tvlValue = pending ? '…' : missing ? '—' : formatGrinderUsdTotal(tvl)

  return (
    <dl className="landing-digest__stats" aria-label="Live fund stats">
      <div>
        <dt>
          <span className={`landing-digest__live${isLive ? '' : ' is-off'}`} aria-hidden="true" />
          Live
        </dt>
        <div className="landing-digest__stats-value">
          <dd>{grindersValue}</dd>
          <span className="landing-digest__stats-unit">
            <img className="landing-digest__stats-grinder" src={STAT_GRINDER_SRC} alt="" aria-hidden="true" />
            Grinders
          </span>
        </div>
        <p>Active bots managing assets volatility</p>
      </div>
      <div>
        <dt>Total value locked</dt>
        <dd>{tvlValue}</dd>
        <p>onchain custodians and private deployments</p>
      </div>
      <div>
        <dt>Yield</dt>
        <dd className="is-yield">{INDICATIVE_APR_RANGE}</dd>
        <span className="landing-digest__stats-unit">Volatile APR</span>
        <p>Modeled range, low vol to high vol</p>
      </div>
    </dl>
  )
}
