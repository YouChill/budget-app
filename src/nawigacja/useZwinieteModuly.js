import { useState } from 'react';

const KLUCZ = 'nawigacja_zwiniete_moduly';

const czytaj = () => {
  try {
    const lista = JSON.parse(localStorage.getItem(KLUCZ));
    return Array.isArray(lista) ? lista : [];
  } catch {
    return [];
  }
};

/** Wspólne dla obu pasków, więc wołane raz, w Aplikacja.jsx. Id modułów zwiniętych w nawigacji (zapamiętane na urządzeniu) i przełącznik. */
export function useZwinieteModuly() {
  const [zwiniete, setZwiniete] = useState(czytaj);
  const przelacz = (id) => {
    const nowe = zwiniete.includes(id) ? zwiniete.filter(z => z !== id) : [...zwiniete, id];
    setZwiniete(nowe);
    try {
      localStorage.setItem(KLUCZ, JSON.stringify(nowe));
    } catch {
      // Zablokowany localStorage: działa, tylko nie pamięta stanu.
    }
  };
  return [zwiniete, przelacz];
}
