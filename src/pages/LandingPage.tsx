import Header from '@landing/components/layout/Header'
import Footer from '@landing/components/layout/Footer'
import { LandingDigest } from '@landing/components/sections/digest/LandingDigest'
import '@landing/landing.css'

export default function LandingPage() {
  return (
    <div className="landing-root landing-root--digest flex flex-col min-h-screen bg-black">
      <Header />
      <div className="flex-1 relative bg-black">
        <LandingDigest />
      </div>
      <Footer />
    </div>
  )
}
