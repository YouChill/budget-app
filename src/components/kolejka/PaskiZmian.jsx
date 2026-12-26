import { useLayoutEffect, useRef } from 'react';
import { odmiana } from '../../utils/format';

const Pasek = ({ children, przycisk, onClick, disabled }) => (
  <div className="rounded-xl bg-sky-50 border border-sky-200 px-4 py-2 text-sm text-sky-900 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
    <span>{children}</span>
    <button onClick={onClick} disabled={disabled} className="min-h-9 font-medium text-sky-900 hover:underline disabled:opacity-50">
      {przycisk}
    </button>
  </div>
);

/**
 * Co zmieniło się w kolejce poza tą listą (#188). Pojawia się i znika nad tabelą
 * bez ruszania jej na ekranie: o tyle, o ile zmienia się wysokość, przewijamy stronę.
 */
export default function PaskiZmian({ rozliczone, doszlo, pokazywanie, onUsun, onPokaz }) {
  const ref = useRef(null);
  const wysokoscRef = useRef(null);
  useLayoutEffect(() => {
    const { height } = ref.current.getBoundingClientRect();
    const roznica = height - (wysokoscRef.current ?? height);
    wysokoscRef.current = height;
    if (roznica !== 0) window.scrollBy(0, roznica);
  });

  const n = rozliczone.length;
  const obok = rozliczone.every(tx => tx._rozliczony === 'obok');
  const zPoprawkami = rozliczone.filter(tx => tx._zmieniony).length;
  // Odstęp (pb zamiast marginesu) jest w środku, żeby wchodził w mierzoną wysokość.
  return (
    <div ref={ref} role="status" aria-label="Zmiany w kolejce" className="mb-0! [overflow-anchor:none]">
      {n > 0 && (
        <div className="pb-4">
          <Pasek przycisk="Usuń z listy" onClick={onUsun}>
            {n} {obok
              ? `${odmiana(n, 'operację', 'operacje', 'operacji')} rozliczono na innym urządzeniu.`
              : odmiana(n, 'operacja jest już rozliczona.', 'operacje są już rozliczone.', 'operacji jest już rozliczonych.')}
            {zPoprawkami > 0 && ` Twoje poprawki (${zPoprawkami}) nie zostaną zapisane.`}
          </Pasek>
        </div>
      )}
      {doszlo > 0 && (
        <div className="pb-4">
          <Pasek przycisk={pokazywanie ? 'Wczytywanie…' : 'Pokaż'} onClick={onPokaz} disabled={pokazywanie}>
            {odmiana(doszlo, 'Doszła', 'Doszły', 'Doszło')} {doszlo} {odmiana(doszlo, 'operacja', 'operacje', 'operacji')}.
          </Pasek>
        </div>
      )}
    </div>
  );
}
