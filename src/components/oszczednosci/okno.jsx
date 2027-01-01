import { useEffect, useRef } from 'react';
import Button from '../Button';
import ModalShell from '../ModalShell';

export const POLE = 'mt-1 block w-full min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-base text-gray-800';

/** Okno z formularzem; `zapis` z useZapis, `akcja` to dodatkowy przycisk po lewej. */
export function Okno({ tytul, opis, zapis, onSubmit, onAnuluj, akcja, children }) {
  const { trwa, blad, zamknij } = zapis;
  const formularzRef = useRef(null);
  // Przycisk z fokusem został zablokowany albo zniknął (następny krok): bez tego Escape by nie działał.
  useEffect(() => {
    const aktywny = document.activeElement;
    if (!aktywny || aktywny === document.body || aktywny.matches(':disabled')) formularzRef.current?.focus();
  }, [trwa, tytul]);
  return (
    <ModalShell onClose={zamknij} labelId="oszczednosci-okno">
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} noValidate ref={formularzRef} tabIndex={-1} className="flex flex-col min-h-0 outline-none">
        <div className="px-6 pt-6 pb-2">
          <h2 id="oszczednosci-okno" className="text-lg font-semibold text-gray-800">{tytul}</h2>
          {opis && <p className="mt-1 text-sm text-gray-500">{opis}</p>}
        </div>
        <div className="px-6 py-2 space-y-4 overflow-y-auto">{children}</div>
        <div className="px-6 pb-6 pt-3 space-y-3">
          {blad && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">{blad}</p>}
          <div className="flex items-center gap-2">
            {akcja}
            <Button type="button" variant="secondary" className="ml-auto min-h-11" disabled={trwa} onClick={onAnuluj}>Anuluj</Button>
            <Button type="submit" className="min-h-11" disabled={trwa}>{trwa ? 'Zapisywanie…' : 'Zapisz'}</Button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
}
