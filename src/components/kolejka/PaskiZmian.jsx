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

const coZrobiono = (rozliczone) => {
  const wykluczone = rozliczone.filter(tx => tx._rozliczony === 'wykluczony').length;
  if (wykluczone === 0) return 'rozliczono';
  return wykluczone === rozliczone.length ? 'wykluczono' : 'rozliczono lub wykluczono';
};

/**
 * Tabela pod paskami stoi na ekranie w miejscu, gdy zmienia się ich wysokość:
 * o tyle samo przewijamy stronę. Za krótką stronę wydłuża `dol`, pas w kolorze,
 * którym kończy się tło aplikacji.
 * Gdy nie ma już dokąd przewinąć w górę, brakujące miejsce zostaje puste
 * (minHeight) — chyba że paski zniknęły po kliknięciu, bo wtedy lista i tak się
 * zmienia.
 */
function useStalaTabela() {
  const pudlo = useRef(null);
  const dol = useRef(null);
  const wysokosc = useRef(null);
  const klik = useRef(false);
  useLayoutEffect(() => {
    const { style } = pudlo.current;
    const zmierz = () => pudlo.current.getBoundingClientRect().height;
    const przewiniecie = window.scrollY;
    style.minHeight = '';
    const teraz = zmierz();
    const cel = przewiniecie + teraz - (wysokosc.current ?? teraz);
    wysokosc.current = teraz;
    if (cel === przewiniecie) return;
    if (cel < 0 && !klik.current) {
      wysokosc.current = teraz - cel;
      style.minHeight = `${teraz - cel}px`;
    }
    klik.current = false;
    dol.current.style.display = 'none';
    const potrzeba = Math.max(cel, 0) + window.innerHeight;
    const { scrollHeight: koniec, clientWidth } = document.documentElement;
    if (koniec < potrzeba) {
      const ramka = pudlo.current.getBoundingClientRect();
      Object.assign(dol.current.style, {
        display: 'block',
        top: `${koniec - ramka.top - window.scrollY}px`,
        height: `${potrzeba - koniec}px`,
        left: `${-ramka.left}px`,
        width: `${clientWidth}px`,
      });
    }
    window.scrollTo(0, Math.max(cel, 0));
  });
  return { pudlo, dol, poKliknieciu: () => { klik.current = true; } };
}

/** Co zmieniło się w kolejce poza tą listą (#188). */
export default function PaskiZmian({ rozliczone, doszlo, pokazywanie, onUsun, onPokaz }) {
  const { pudlo, dol, poKliknieciu } = useStalaTabela();
  const kliknij = (fn) => () => { poKliknieciu(); fn(); };

  const n = rozliczone.length;
  const obok = rozliczone.every(tx => tx._rozliczony !== 'niepewne');
  const zPoprawkami = rozliczone.filter(tx => tx._zmieniony).length;
  // Odstęp (pb zamiast marginesu) jest w środku, żeby wchodził w mierzoną wysokość.
  return (
    <div ref={pudlo} role="status" aria-label="Zmiany w kolejce" className="relative mb-0! [overflow-anchor:none]">
      <div ref={dol} aria-hidden="true" className="absolute bg-indigo-50" style={{ display: 'none' }} />
      {n > 0 && (
        <div className="pb-4">
          <Pasek przycisk="Usuń z listy" onClick={kliknij(onUsun)}>
            {n} {obok
              ? `${odmiana(n, 'operację', 'operacje', 'operacji')} ${coZrobiono(rozliczone)} na innym urządzeniu.`
              : odmiana(n, 'operacja jest już rozliczona.', 'operacje są już rozliczone.', 'operacji jest już rozliczonych.')}
            {zPoprawkami > 0 && ` Twoje poprawki (${zPoprawkami}) nie zostaną zapisane.`}
          </Pasek>
        </div>
      )}
      {doszlo > 0 && (
        <div className="pb-4">
          <Pasek przycisk={pokazywanie ? 'Wczytywanie…' : 'Pokaż'} onClick={kliknij(onPokaz)} disabled={pokazywanie}>
            {odmiana(doszlo, 'Doszła', 'Doszły', 'Doszło')} {doszlo} {odmiana(doszlo, 'operacja', 'operacje', 'operacji')}.
          </Pasek>
        </div>
      )}
    </div>
  );
}
