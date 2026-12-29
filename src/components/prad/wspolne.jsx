import { useLayoutEffect, useRef } from 'react';
import { ResponsiveContainer } from 'recharts';
import Button from '../Button';
import { Icons } from '../Icons';

export const OS = { tick: { fontSize: 11, fill: '#64748b' }, tickLine: false };
export const SIATKA = { stroke: '#f1f5f9', vertical: false };
export const MARGINES = { top: 8, right: 8, left: 0, bottom: 0 };

export function Karta({ tytul, opis, akcja, children }) {
  return (
    <section className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm p-4 sm:p-6">
      {tytul && (
        <div className={`flex items-start justify-between gap-3 ${children ? 'mb-4' : ''}`}>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-800">{tytul}</h2>
            {opis && <p className="mt-0.5 text-sm text-gray-500">{opis}</p>}
          </div>
          {akcja}
        </div>
      )}
      {children}
    </section>
  );
}

export function Kafelek({ tytul, wartosc, opis, dobrze, className = '' }) {
  const kolor = dobrze == null ? 'text-gray-500' : dobrze ? 'text-emerald-700' : 'text-rose-700';
  return (
    <div className={`rounded-2xl bg-white/80 border border-gray-100 shadow-sm p-4 ${className}`}>
      <p className="text-sm text-gray-500">{tytul}</p>
      <p className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-gray-800">{wartosc}</p>
      {opis && <p className={`mt-1 text-xs ${kolor}`}>{opis}</p>}
    </div>
  );
}

const TONY = {
  uwaga: 'bg-amber-50 text-amber-800 border-amber-200',
  info: 'bg-indigo-50 text-indigo-700 border-indigo-100',
  szary: 'bg-gray-100 text-gray-600 border-gray-200',
};
export const Znacznik = ({ ton = 'szary', children }) => (
  <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${TONY[ton]}`}>{children}</span>
);

export function Legenda({ pozycje }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs text-gray-600">
      {pozycje.map(({ nazwa, kolor, blady, linia }) => (
        <li key={nazwa} className="flex items-center gap-1.5">
          <span className={linia ? 'w-4 h-0.5 rounded' : 'w-2.5 h-2.5 rounded-sm'} style={{ backgroundColor: kolor, opacity: blady ? 0.35 : 1 }} />
          {nazwa}
        </li>
      ))}
    </ul>
  );
}

/** Kontener wykresu; `opis` mówi czytnikom ekranu, co na nim jest. */
export const Wykres = ({ opis, wysokosc, children }) => (
  <div role="figure" aria-label={opis}>
    <ResponsiveContainer width="100%" height={wysokosc}>{children}</ResponsiveContainer>
  </div>
);

/** Dymek wykresu: `wiersze(punkt)` → [{ nazwa, wartosc, kolor }]. */
export function Dymek({ active, payload, tytul, wiersze }) {
  const punkt = payload?.[0]?.payload;
  if (!active || !punkt) return null;
  return (
    <div className="bg-white rounded-xl shadow-lg border border-gray-100 px-3 py-2 text-sm">
      <p className="font-semibold text-gray-800">{tytul(punkt)}</p>
      {wiersze(punkt).filter(Boolean).map(({ nazwa, wartosc, kolor }) => (
        <p key={nazwa} className="flex items-center gap-1.5 text-gray-600">
          {kolor && <span className="w-2 h-2 rounded-full" style={{ backgroundColor: kolor }} />}
          {nazwa}: <span className="font-medium text-gray-800">{wartosc}</span>
        </p>
      ))}
    </div>
  );
}

/** Dane, ładowanie albo błąd z ponowieniem — nigdy zera zamiast błędu (#219). */
export function Stan({ zapytanie, czego = 'danych o prądzie', children }) {
  if (zapytanie.dane !== undefined) {
    return (
      <>
        {zapytanie.blad && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-rose-50 border border-rose-200 px-4 py-2 text-sm text-rose-700">
            Nie udało się odświeżyć. Widać poprzednie dane.
            <button onClick={zapytanie.refresh} className="min-h-11 font-medium hover:underline">Spróbuj ponownie</button>
          </div>
        )}
        {children(zapytanie.dane)}
      </>
    );
  }
  if (zapytanie.isLoading) {
    return <div role="status" className="flex items-center justify-center gap-3 py-20 text-gray-500"><Icons.Loader /><span>Ładowanie danych...</span></div>;
  }
  return (
    <div role="alert" className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm px-6 py-16 text-center space-y-4">
      <p className="text-sm text-gray-600">Nie udało się wczytać {czego}.</p>
      <Button onClick={zapytanie.refresh}>Spróbuj ponownie</Button>
    </div>
  );
}

/** Nowe gospodarstwo: skąd wziąć dane. */
export const PustyStan = () => (
  <Karta tytul="Nie ma jeszcze danych o prądzie">
    <ol className="list-decimal pl-5 space-y-2 text-sm text-gray-600">
      <li>Na Macu zaimportuj historię licznika i pompy oraz parametry: taryfy, faktury i koszt inwestycji.</li>
      <li>Potem co tydzień lub miesiąc uruchamiaj <code>python -m energia sync</code>.</li>
    </ol>
    <a href="https://github.com/YouChill/budget-app/blob/main/scripts/energia/README.md" target="_blank" rel="noreferrer"
      className="mt-3 inline-flex items-center min-h-11 text-sm font-medium text-indigo-700 hover:underline">
      Instrukcja krok po kroku
    </a>
  </Karta>
);

/** Przełącznik jednokrotnego wyboru (np. rok). */
export function Przelacznik({ etykieta, opcje, wybrana, onZmiana }) {
  const ref = useRef(null);
  // Długa lista przewija się w poziomie — wybrana opcja ma być widoczna.
  useLayoutEffect(() => {
    const pasek = ref.current;
    const przycisk = pasek.querySelector('[aria-pressed="true"]');
    if (przycisk) pasek.scrollLeft = przycisk.offsetLeft - (pasek.clientWidth - przycisk.offsetWidth) / 2;
  }, [wybrana]);
  return (
    <div ref={ref} role="group" aria-label={etykieta} className="relative flex gap-1 bg-white rounded-2xl shadow-sm border border-gray-100 p-1 overflow-x-auto">
      {opcje.map(({ id, nazwa }) => (
        <button key={id} onClick={() => onZmiana(id)} aria-pressed={id === wybrana}
          className={`flex-1 min-h-11 rounded-xl px-3 text-sm font-medium whitespace-nowrap transition-colors ${id === wybrana ? 'bg-indigo-100 text-indigo-700' : 'text-gray-600 hover:bg-gray-100'}`}>
          {nazwa}
        </button>
      ))}
    </div>
  );
}

/** Tabela pod wykresem, zwinięta — te same liczby bez najeżdżania myszą. */
export const Szczegoly = ({ tytul = 'Pokaż liczby', children }) => (
  <details className="mt-3">
    <summary className="min-h-11 flex items-center cursor-pointer text-sm font-medium text-indigo-700">{tytul}</summary>
    {children}
  </details>
);

/** Prosta tabela; pierwsza kolumna do lewej, reszta do prawej. */
export function Tabela({ naglowki, wiersze }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-xs text-gray-500 border-b border-gray-200">
          {naglowki.map((n, i) => <th key={n} scope="col" className={`py-2 font-medium align-bottom ${i ? 'text-right pl-2' : 'text-left'}`}>{n}</th>)}
        </tr>
      </thead>
      <tbody>
        {wiersze.map(({ id, komorki }) => (
          <tr key={id} className="border-b border-gray-100 last:border-0">
            {komorki.map((k, i) => <td key={i} className={`py-2 align-top ${i ? 'text-right pl-2 tabular-nums text-gray-700' : 'text-gray-800'}`}>{k}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
