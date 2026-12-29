import { useEffect, useLayoutEffect, lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { ToastContainer } from 'react-toastify'
import Header from './components/Header'
import Footer from './components/Footer'
import { navigateToGraiSection } from './utils/graiNavigation'
import { bindAppNavigate } from './utils/navigate'
import { primeBullSound } from './utils/playBullSound'
import { useWalletContext } from './wallets'
import './App.css'

/** Landing / legal — no EVM wallet stack or Arbitrum protocol reads. */
function pathNeedsEvmStack(pathname: string): boolean {
  return (
    pathname !== '/' &&
    pathname !== '/b2b' &&
    pathname !== '/b2b2c' &&
    pathname !== '/privacy' &&
    pathname !== '/terms' &&
    pathname !== '/risk'
  )
}

const GraiPage = lazy(() => import('./pages/GraiPage'))
const GrindersPage = lazy(() => import('./pages/GrindersPage'))
const GrsPage = lazy(() => import('./pages/GrsPage'))
const AffiliatesPage = lazy(() => import('./pages/AffiliatesPage'))
const BacktestPage = lazy(() => import('./pages/BacktestPage'))
const LandingPage = lazy(() => import('./pages/LandingPage'))
const B2b2cPage = lazy(() => import('./pages/B2b2cPage'))
const LegalPage = lazy(() => import('./pages/LegalPage'))

function titleFromPath(pathname: string): string {
  if (pathname === '/') return 'GrindURUS'
  if (pathname === '/b2b' || pathname === '/b2b2c') return 'B2B proposal'
  if (pathname.startsWith('/backtest')) return 'Backtest'
  if (pathname.startsWith('/grinders')) return 'Grinders'
  if (pathname.startsWith('/grs')) return 'GRS'
  if (
    pathname === '/affiliates' ||
    pathname.startsWith('/affiliates/') ||
    pathname === '/affiliate' ||
    pathname.startsWith('/affiliate/') ||
    pathname === '/aff' ||
    pathname.startsWith('/aff/')
  ) {
    return 'Affiliates'
  }
  if (pathname === '/privacy') return 'Privacy Policy'
  if (pathname === '/terms') return 'Terms of Service'
  if (pathname === '/risk') return 'Risk Disclosure'
  if (pathname === '/grai/manage') return 'GRAI — Grinder management'
  return 'GRAI'
}

function LandingRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading…
        </div>
      }
    >
      <LandingPage />
    </Suspense>
  )
}

function GraiManageRedirect() {
  const navigate = useNavigate()

  useEffect(() => {
    navigate('/grinders#allocate', { replace: true })
    navigateToGraiSection('allocate')
  }, [navigate])

  return null
}

function GraiRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading GRAI…
        </div>
      }
    >
      <GraiPage />
    </Suspense>
  )
}

function GrindersRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading grinders…
        </div>
      }
    >
      <GrindersPage />
    </Suspense>
  )
}

function GrsRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading GRS…
        </div>
      }
    >
      <GrsPage />
    </Suspense>
  )
}

function AffiliatesRedirect() {
  const { hash, search } = useLocation()
  return <Navigate to={`/affiliates${search}${hash}`} replace />
}

function AffiliatesRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading affiliates…
        </div>
      }
    >
      <AffiliatesPage />
    </Suspense>
  )
}

function BacktestRoute() {
  // Do not wait for the EVM wallet stack — wagmi/RainbowKit can take a long time
  // (and never becomes ready if Solana is selected). BacktestPage reads wallet
  // via snapshots / context defaults until stacks finish warming.
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading backtest…
        </div>
      }
    >
      <BacktestPage />
    </Suspense>
  )
}

function LegalRoute() {
  return (
    <Suspense
      fallback={
        <div className="App-main-loading" role="status">
          Loading…
        </div>
      }
    >
      <LegalPage />
    </Suspense>
  )
}

function AppNavigateBinder() {
  const navigate = useNavigate()

  useLayoutEffect(() => {
    bindAppNavigate(navigate)
    return () => bindAppNavigate(null)
  }, [navigate])

  return null
}

/** Landing CTAs keep window scrollY; reset to top on bare path changes (hash sections scroll themselves). */
function ScrollToTopOnNavigate() {
  const { pathname, hash } = useLocation()

  useLayoutEffect(() => {
    if (hash) return
    window.scrollTo(0, 0)
  }, [pathname, hash])

  return null
}

function App() {
  const { pathname } = useLocation()
  const { warmEvmStack } = useWalletContext()
  const isLanding = pathname === '/' || pathname === '/b2b' || pathname === '/b2b2c'

  useEffect(() => {
    document.title = titleFromPath(pathname)
  }, [pathname])

  // Defer wagmi / Arbitrum RPC until Open App (or any non-marketing route).
  useEffect(() => {
    if (pathNeedsEvmStack(pathname)) warmEvmStack()
  }, [pathname, warmEvmStack])

  useEffect(() => {
    const prime = () => {
      primeBullSound()
    }
    window.addEventListener('pointerdown', prime, { once: true })
    window.addEventListener('keydown', prime, { once: true })
    return () => {
      window.removeEventListener('pointerdown', prime)
      window.removeEventListener('keydown', prime)
    }
  }, [])

  return (
    <div className={`App${isLanding ? ' App--landing' : ''}`}>
      <AppNavigateBinder />
      <ScrollToTopOnNavigate />
      {isLanding ? null : <Header />}
      <main className={isLanding ? 'App-main App-main--landing' : 'App-main'}>
        <Routes>
          <Route path="/" element={<LandingRoute />} />
          <Route
            path="/b2b"
            element={
              <Suspense
                fallback={
                  <div className="App-main-loading" role="status">
                    Loading…
                  </div>
                }
              >
                <B2b2cPage />
              </Suspense>
            }
          />
          <Route path="/b2b2c" element={<Navigate to="/b2b" replace />} />
          <Route path="/grai" element={<GraiRoute />} />
          <Route path="/grinders" element={<GrindersRoute />} />
          <Route path="/grs" element={<GrsRoute />} />
          <Route path="/affiliates" element={<AffiliatesRoute />} />
          <Route path="/affiliate" element={<AffiliatesRedirect />} />
          <Route path="/aff" element={<AffiliatesRedirect />} />
          <Route path="/grai/manage" element={<GraiManageRedirect />} />
          <Route path="/backtest" element={<BacktestRoute />} />
          <Route path="/privacy" element={<LegalRoute />} />
          <Route path="/terms" element={<LegalRoute />} />
          <Route path="/risk" element={<LegalRoute />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <Footer />
      <ToastContainer position="bottom-right" newestOnTop />
    </div>
  )
}

export default App

