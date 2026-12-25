import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { products } from './catalog'
import { bootstrapCatalogProducts } from './catalogVisibility'
import './styles.css'

const App = lazy(() => import('./App'))
const Showcase = lazy(() => import('./Showcase'))
const ShowcaseScene = lazy(() => import('./ShowcaseScene'))
const Admin = lazy(() => import('./Admin'))
const Profile = lazy(() => import('./Profile'))
const Business = lazy(() => import('./Business'))
const requestedArt = new URLSearchParams(location.search).get('art')
const art = requestedArt === 'room' || products.some((product) => product.id === requestedArt) ? requestedArt : null
const pathname = location.pathname.replace(/\/$/, '')
const admin = pathname === '/admin' || /^\/admin\/catalog\/[^/]+$/.test(pathname)
const profile = pathname === '/profile'
const shopper = pathname === '/for-shoppers'
const business = pathname === '/for-business' || pathname === '/b2b'
const planner = pathname === '/planner' || (pathname === '' && !requestedArt) || location.hash.startsWith('#project=')
document.body.classList.toggle('showcase-page', !planner && !admin && !profile)
document.body.classList.toggle('business-page', business && !planner)
if (planner) document.title = 'Formivo — see your home in 3D'
if (profile) document.title = 'Formivo — your profile'
if (shopper) document.title = 'Formivo — Make room for possibility.'
if (business && !planner) {
  document.title = 'Formivo for business — spatial shopping for furniture'
  document.querySelector('meta[name="description"]')?.setAttribute('content', 'Formivo helps online furniture stores turn their catalogue into an interactive room-scale shopping experience.')
  document.querySelector('meta[property="og:title"]')?.setAttribute('content', 'Formivo for business — spatial shopping for furniture')
  document.querySelector('meta[property="og:description"]')?.setAttribute('content', 'Turn your furniture catalogue into interactive 3D products and help shoppers see the fit before they buy.')
}
if (admin) document.title = 'Formivo — admin dashboard'

const root = createRoot(document.getElementById('root')!)
const page = <StrictMode><Suspense fallback={<div role="status" style={{ padding: 32 }}>Opening Formivo…</div>}>{admin ? <Admin /> : profile ? <Profile /> : planner ? <App /> : art ? <div style={{ width: '100vw', height: '100dvh' }}><ShowcaseScene art product={art === 'room' ? undefined : art} /></div> : business ? <Business /> : <Showcase />}</Suspense></StrictMode>
if (planner) {
  root.render(<div role="status" style={{ padding: 32 }}>Opening your catalogue…</div>)
  void bootstrapCatalogProducts().then(() => root.render(page))
} else root.render(page)
