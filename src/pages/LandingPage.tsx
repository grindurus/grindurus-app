import Header from '@landing/components/layout/Header'
import { LandingDigest } from '@landing/components/sections/digest/LandingDigest'
import '@landing/landing.css'

export default function LandingPage() {
  return (
    <div className="landing-root landing-root--digest flex flex-col flex-1 bg-black">
      <Header />
      <div className="flex-1 relative bg-black">
        <LandingDigest />
      </div>
    </div>
  )
}
