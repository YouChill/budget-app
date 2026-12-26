import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from 'react-router/dom'
import { AuthProvider } from './contexts/AuthContext'
import { ToastProvider } from './contexts/ToastContext'
import { trasy } from './nawigacja/trasy'
import { utworzRouter } from './nawigacja/router'
import { usunStaryPostepImportu } from './lib/staryImport'
import PasekNowejWersji from './components/PasekNowejWersji'
import { pilnujWersji } from './lib/nowaWersja'
import './index.css'

usunStaryPostepImportu()
if (import.meta.env.PROD) pilnujWersji()

const router = utworzRouter(trasy)

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider>
      <ToastProvider>
        <RouterProvider router={router} />
        <PasekNowejWersji />
      </ToastProvider>
    </AuthProvider>
  </React.StrictMode>,
)
