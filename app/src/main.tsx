import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error -- no type declarations for @ambientcss/css
import '@ambientcss/css'
import './fonts'
import './index.css'
// Before the first render, so the opening paint is already the tier this device gets and
// nothing has to strip itself down a frame later.
import { initPerfTier } from './perf'
import './perf.css'
import App from './App.tsx'
import { loadLocalGraphs } from './localSource'

initPerfTier()

// The routes resolve synchronously from the graphs in memory, so they are loaded first:
// the CLI's library, or on the website (`vite build --mode site`) the showcase data file.
const seeded = import.meta.env.MODE === 'site'
  ? import('./demoSource').then((m) => m.loadDemoGraphs())
  : loadLocalGraphs()
void seeded.finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
