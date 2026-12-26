import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { otworzWpisModala } from '../lib/historiaModali';
import { useNiezapisane } from '../hooks/useNiezapisane';

// Współdzielona powłoka modali: overlay + panel z semantyką dialogu
// (role="dialog", aria-modal), pułapką focusa, zamykaniem Escape i kliknięciem
// w tło oraz integracją z historią przeglądarki — systemowy „wstecz"
// (istotny w PWA na mobile) zamyka modal zamiast całej aplikacji.

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ModalShell({
  onClose,
  children,
  labelId,
  ariaLabel,
  maxWidth = 'max-w-md',
  z = 'z-50',
  overlayTint = 'bg-black/50',
  sheet = true,
  historia = true,
}) {
  useNiezapisane(true);
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Historia: otwarcie modala odkłada wpis, „wstecz" go zamyka; zamknięcie
  // w inny sposób (X, Escape, tło) konsumuje odłożony wpis przez history.back().
  // `historia={false}`: bez wpisu — dla dialogu pokazywanego w trakcie
  // zablokowanej nawigacji, gdy router sam przestawia historię.
  // Layout effect: wpis musi być w historii, zanim okno będzie widać. Po
  // narysowaniu (useEffect) szybkie „wstecz" trafiało w poprzedni wpis i nie
  // zamykało okna — stąd też niestabilny test wylogowania.
  useLayoutEffect(() => {
    if (!historia) return;
    return otworzWpisModala(() => onCloseRef.current());
  }, [historia]);

  // Focus: przenieś do pierwszego elementu panelu przy otwarciu,
  // przywróć poprzedni po zamknięciu.
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const panel = panelRef.current;
    const firstFocusable = panel?.querySelector(FOCUSABLE_SELECTOR);
    (firstFocusable || panel)?.focus();
    return () => previouslyFocused?.focus?.();
  }, []);

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCloseRef.current();
      return;
    }
    if (e.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusables = panel.querySelectorAll(FOCUSABLE_SELECTOR);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className={`fixed inset-0 ${z} flex ${
        sheet ? 'items-end pt-[env(safe-area-inset-top)] sm:items-center sm:p-4' : 'items-center p-4'
      } justify-center ${overlayTint} backdrop-blur-sm`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        aria-label={ariaLabel}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={`w-full ${maxWidth} max-h-[95vh] sm:max-h-[90vh] ${
          sheet ? 'rounded-t-3xl sm:rounded-3xl pb-[env(safe-area-inset-bottom)] sm:pb-0' : 'rounded-2xl'
        } bg-white shadow-2xl flex flex-col overflow-hidden outline-none`}
      >
        {children}
      </div>
    </div>
  );
}
