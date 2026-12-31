import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import './lib/analytics'
import App from './App.tsx'
import { startTheme } from './lib/theme'
import { isRetryable } from './lib/api'
import { SessionProvider } from './context/SessionContext.tsx'
import { CycleProvider } from './context/CycleContext.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'

/**
 * Every screen will read through the Worker, which has a daily request budget,
 * so the defaults stop spending it on nothing:
 * - staleTime 30s: navigating back to a screen reuses what it just loaded.
 * - no refetch on window focus: switching tabs used to refetch every query on
 *   the page. A query that must stay live opts back in on its own.
 * - no retrying a 4xx: a 403 or 409 will answer the same the second time.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, err) => isRetryable(err) && failureCount < 2,
    },
    mutations: {
      retry: false,
    },
  },
})

startTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SessionProvider>
          <CycleProvider>
            <ErrorBoundary>
              <App />
            </ErrorBoundary>
          </CycleProvider>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
