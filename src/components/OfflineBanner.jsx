import { odmiana } from '../utils/format';

const WifiOffIcon = () => (
  <svg aria-hidden="true" className="shrink-0" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="2" y1="2" x2="22" y2="22"></line>
    <path d="M8.5 16.5a5 5 0 0 1 7 0"></path>
    <path d="M2 8.82a15 15 0 0 1 4.17-2.65"></path>
    <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"></path>
    <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"></path>
    <path d="M5 12.86a10 10 0 0 1 5.17-2.87"></path>
    <line x1="12" y1="20" x2="12.01" y2="20"></line>
  </svg>
);

const SyncIcon = () => (
  <svg aria-hidden="true" className="shrink-0 animate-spin" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12a9 9 0 1 1-6.219-8.56"></path>
  </svg>
);

const RAMKA = 'px-4 pt-[calc(0.25rem+env(safe-area-inset-top))] pb-1 text-sm font-medium flex items-center justify-center gap-2';

// Pasek nad nagłówkiem: brak sieci i niewysłane zmiany, także przy działającej
// sieci (#236). Dotknięcie otwiera listę niewysłanych.
export default function OfflineBanner({ isOffline, pendingCount, isSyncing, onPokaz, onWyslij }) {
  const niewyslane = `${pendingCount} ${odmiana(pendingCount, 'zmiana niewysłana', 'zmiany niewysłane', 'zmian niewysłanych')}`;
  const trybOffline = 'Tryb offline — zmiany transakcji zsynchronizują się po połączeniu';

  return (
    <>
      {/* Zawsze w dokumencie, bo czytnik ogłasza tylko zmianę istniejącego
          elementu. Bez „Wysyłanie…”: ponowienia mówiłyby to co chwilę. */}
      <p role="status" className="sr-only">
        {[isOffline && 'Tryb offline', pendingCount > 0 && niewyslane].filter(Boolean).join('. ')}
      </p>

      {isOffline && (
        <div className={`${RAMKA} bg-gradient-to-r from-amber-500 to-orange-500 text-white`}>
          {pendingCount > 0 ? (
            <button type="button" onClick={onPokaz} aria-haspopup="dialog" className="min-h-11 rounded-lg px-1 flex items-center gap-2 text-left">
              <WifiOffIcon />
              <span>
                {trybOffline}
                <span className="ml-1 inline-flex items-center bg-white/20 rounded-full px-2 py-0.5 text-xs underline underline-offset-2">
                  {pendingCount} do synchronizacji
                </span>
              </span>
            </button>
          ) : (
            <span className="py-1.5 flex items-center gap-2"><WifiOffIcon />{trybOffline}</span>
          )}
        </div>
      )}

      {!isOffline && pendingCount > 0 && (
        <div className={`${RAMKA} bg-amber-100 border-b border-amber-200 text-amber-900`}>
          <button
            type="button"
            onClick={onPokaz}
            aria-haspopup="dialog"
            className="min-h-11 rounded-lg px-1 flex items-center gap-2 text-left underline underline-offset-2 hover:text-amber-950"
          >
            {niewyslane}
          </button>
          {/* aria-disabled zamiast disabled: przycisk nie gubi focusu w trakcie wysyłania */}
          <button
            type="button"
            onClick={isSyncing ? undefined : onWyslij}
            aria-disabled={isSyncing}
            className="min-h-11 shrink-0 rounded-lg px-3 flex items-center gap-2 font-semibold hover:bg-amber-200 aria-disabled:opacity-70 aria-disabled:cursor-default"
          >
            {isSyncing ? <><SyncIcon /> Wysyłanie…</> : 'Wyślij ponownie'}
          </button>
        </div>
      )}
    </>
  );
}
