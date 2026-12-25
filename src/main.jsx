import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from 'react-router/dom'
import { AuthProvider } from './contexts/AuthContext'
import { ToastProvider } from './contexts/ToastContext'
import { trasy } from './nawigacja/trasy'
import { utworzRouter } from './nawigacja/router'
import { usunStaryPostepImportu } from './lib/staryImport'
import './index.css'

usunStaryPostepImportu()

const router = utworzRouter(trasy)

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </AuthProvider>
  </React.StrictMode>,
)
