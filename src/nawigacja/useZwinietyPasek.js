import { useState } from 'react';

const KLUCZ = 'nawigacja_zwinieta';

const czytaj = () => {
  try {
    return localStorage.getItem(KLUCZ) === '1';
  } catch {
    return false;
  }
};

// Zwinięcie lewego paska, zapamiętane na urządzeniu.
export function useZwinietyPasek() {
  const [zwiniety, setZwiniety] = useState(czytaj);
  const przelacz = () => {
    const nowy = !zwiniety;
    setZwiniety(nowy);
    try {
      localStorage.setItem(KLUCZ, nowy ? '1' : '0');
    } catch {
      // Zablokowany localStorage — pasek działa, tylko nie pamięta stanu.
    }
  };
  return [zwiniety, przelacz];
}
