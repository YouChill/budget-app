import { useEffect, useRef, useState } from 'react';
import Button from './Button';
import ConfirmDialog from './ConfirmDialog';
import { Icons } from './Icons';
import ModalShell from './ModalShell';
import { czyOdrzucona, opisPowodu } from '../lib/bledyWysylki';
import { czyTylkoZmienione } from '../lib/zmianyTransakcji';
import { kluczTransakcji } from '../services/offlineQueue';
import { formatCurrency } from '../utils/calculations';
import { formatDate, odmiana } from '../utils/format';

const RODZAJE = {
  addTransakcja: { nazwa: 'Dodanie', styl: 'bg-emerald-100 text-emerald-800' },
  updateTransakcja: { nazwa: 'Edycja', styl: 'bg-indigo-100 text-indigo-800' },
  deleteTransakcja: { nazwa: 'Usunięcie', styl: 'bg-rose-100 text-rose-800' },
};

// Każda zmiana z tym, na co czeka, i z danymi transakcji. Usunięcie zapisane
// starszą wersją zna tylko id — dane bierzemy wtedy z wcześniejszej zmiany.
function opiszZmiany(operacje) {
  const wczesniejsze = new Map();
  return operacje.map(op => {
    const klucz = kluczTransakcji(op);
    const poprzednie = wczesniejsze.get(klucz) ?? [];
    wczesniejsze.set(klucz, [...poprzednie, op]);
    const znane = [op.payload?.transakcja, op.przed, ...poprzednie.map(p => p.payload?.transakcja).reverse()];
    return {
      op,
      wczesniejsza: poprzednie[0] ?? null,
      pozniejsze: operacje.filter(o => kluczTransakcji(o) === klucz && o !== op && !poprzednie.includes(o)),
      czekaDodanie: poprzednie[0]?.action === 'addTransakcja',
      zalezne: op.action === 'addTransakcja' ? operacje.filter(o => o !== op && kluczTransakcji(o) === klucz).length : 0,
      transakcja: znane.find(t => t?.data) ?? null,
    };
  });
}

const nazwaTransakcji = (t) => t.komentarz || [t.kategoria, t.podkategoria].filter(Boolean).join(' / ');

const SKUTKI = {
  addTransakcja: 'Transakcja nie trafi do budżetu.',
  updateTransakcja: 'Transakcja zostanie w budżecie bez tej edycji.',
  deleteTransakcja: 'Transakcja zostanie w budżecie.',
};

const CZEKA_EDYCJA = 'Późniejsza edycja tej transakcji nadal czeka na wysłanie. Zapisze tylko to, co w niej zmieniono.';
// Edycja ze starszej wersji aplikacji zapisuje wszystkie pola, więc zwykle niesie też usuwaną.
const CZEKA_CALA = 'Późniejsza edycja tej transakcji nadal czeka na wysłanie. Zapisze wszystkie jej dane, więc może zawierać też tę zmianę.';
const CZEKA_USUNIECIE = 'Usunięcie tej transakcji nadal czeka na wysłanie.';

// Transakcji, której dodanie jeszcze czeka, nie ma w budżecie.
const SKUTKI_PRZED_DODANIEM = {
  updateTransakcja: 'Dodanie tej transakcji nadal czeka na wysłanie, już bez tej edycji.',
  deleteTransakcja: 'Dodanie tej transakcji nadal czeka na wysłanie.',
};

// Co zostanie w kolejce po usunięciu edycji, za którą czekają `pozniejsze` zmiany.
function coCzekaDalej(pozniejsze) {
  if (pozniejsze.length === 0) return null;
  if (pozniejsze.at(-1).action === 'deleteTransakcja') return CZEKA_USUNIECIE;
  return pozniejsze.every(o => czyTylkoZmienione(o.payload.transakcja)) ? CZEKA_EDYCJA : CZEKA_CALA;
}

function pytanieOUsuniecie({ op, zalezne, pozniejsze, czekaDodanie }) {
  const czekaDalej = op.action === 'updateTransakcja' ? coCzekaDalej(pozniejsze) : null;
  // Skutek jest pewny, gdy żadna późniejsza zmiana nie niesie tej ani nie usuwa transakcji.
  const bezNiej = !czekaDalej || czekaDalej === CZEKA_EDYCJA;
  return [
    // Po zerwanym połączeniu albo awarii mogła zginąć sama odpowiedź.
    op.attempts > 0 && !czyOdrzucona(op)
      ? 'Aplikacja przestanie wysyłać tę zmianę. Mogła już dotrzeć mimo błędu — sprawdź to na liście miesiąca.'
      : bezNiej && (czekaDodanie ? SKUTKI_PRZED_DODANIEM : SKUTKI)[op.action],
    czekaDalej,
    zalezne > 0 && `Razem z nią ${odmiana(zalezne, 'zniknie', 'znikną', 'zniknie')} ${zalezne} ${odmiana(zalezne, 'późniejsza niewysłana zmiana', 'późniejsze niewysłane zmiany', 'późniejszych niewysłanych zmian')} tej transakcji.`,
    'Tego nie można cofnąć.',
  ].filter(Boolean).join(' ');
}

// Lista niewysłanych zmian zalogowanego użytkownika (#236, #240). Tylko tutaj
// (i przy wylogowaniu) można usunąć zmianę, która nie dotarła na serwer.
export default function NiewyslaneZmiany({ operacje, usuwanaId, isOffline, isSyncing, onWyslij, onUsun, onClose }) {
  const [usuwaneId, setUsuwaneId] = useState(null);
  // Listę otworzyła próba zmiany transakcji, która czeka na usunięcie (#249).
  const czekaUsuniecie = Boolean(usuwanaId) && operacje.some(op => op.action === 'deleteTransakcja' && op.payload.id === usuwanaId);
  const zmiany = opiszZmiany(operacje);
  // Zmiana mogła się wysłać przy otwartym pytaniu — wtedy pytanie znika.
  const usuwana = zmiany.find(z => z.op.id === usuwaneId);

  // Przycisk z focusem znika razem z wysłaną albo usuniętą zmianą. Bez focusu
  // w oknie nie działałby Escape ani pułapka Tab.
  const naglowekRef = useRef(null);
  useEffect(() => {
    if (document.activeElement === document.body) naglowekRef.current?.focus();
  }, [operacje, usuwaneId]);

  return (
    <>
      <ModalShell onClose={onClose} labelId="niewyslane-tytul" maxWidth="max-w-lg">
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
          <div className="min-w-0">
            <h2 id="niewyslane-tytul" ref={naglowekRef} tabIndex={-1} className="text-lg font-semibold text-gray-800 outline-none">
              Niewysłane zmiany ({zmiany.length})
            </h2>
            {zmiany.length > 0 && <p className="mt-1 text-sm text-gray-600">Są zapisane tylko na tym urządzeniu.</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="-mr-2 -mt-2 w-11 h-11 shrink-0 flex items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100"
          >
            <Icons.X />
          </button>
        </div>

        {czekaUsuniecie && (
          <p role="alert" className="mx-5 mb-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
            Ta transakcja czeka na usunięcie. Żeby ją zachować albo zmienić, usuń z tej listy jej „Usunięcie”.
          </p>
        )}

        {zmiany.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-gray-600">Nic nie czeka na wysłanie.</p>
        ) : (
          <ul className="flex-1 min-h-0 overflow-y-auto divide-y divide-gray-100 border-y border-gray-100">
            {zmiany.map(({ op, wczesniejsza, transakcja }) => {
              const { nazwa, styl } = RODZAJE[op.action] ?? { nazwa: 'Zmiana', styl: 'bg-gray-100 text-gray-800' };
              const odrzucona = !wczesniejsza && czyOdrzucona(op);
              return (
                <li key={op.id} className="px-5 py-3 flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${styl}`}>{nazwa}</span>
                      {transakcja && <span className="text-gray-600">{formatDate(transakcja.data)}</span>}
                      {transakcja?.kwota != null && (
                        <span className="ml-auto font-semibold text-gray-800 whitespace-nowrap">
                          {transakcja.typ === 'Wydatek' ? '-' : '+'}{formatCurrency(transakcja.kwota)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-medium text-gray-800 break-words">
                      {transakcja ? nazwaTransakcji(transakcja) : 'Transakcja bez zapisanych szczegółów'}
                    </p>
                    <p className={`mt-0.5 text-sm ${odrzucona ? 'text-rose-700' : 'text-gray-600'}`}>
                      {opisPowodu(op, { isOffline, wczesniejsza })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={isSyncing ? undefined : () => setUsuwaneId(op.id)}
                    aria-disabled={isSyncing}
                    aria-label={`Usuń: ${nazwa}${transakcja ? `, ${nazwaTransakcji(transakcja)}, ${formatDate(transakcja.data)}` : ''}`}
                    className="-mr-2 min-h-11 shrink-0 rounded-xl px-2 text-sm font-medium text-rose-700 hover:bg-rose-50 aria-disabled:opacity-50 aria-disabled:cursor-default"
                  >
                    Usuń
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="p-4 flex gap-3">
          <Button variant="secondary" className="flex-1 min-h-11" onClick={onClose}>Zamknij</Button>
          {zmiany.length > 0 && !isOffline && (
            <Button
              className="flex-1 min-h-11 aria-disabled:opacity-60 aria-disabled:cursor-default"
              onClick={isSyncing ? undefined : onWyslij}
              aria-disabled={isSyncing}
            >
              {isSyncing ? 'Wysyłanie…' : 'Wyślij ponownie'}
            </Button>
          )}
        </div>
      </ModalShell>

      {usuwana && (
        <ConfirmDialog
          title="Usunąć niewysłaną zmianę?"
          message={pytanieOUsuniecie(usuwana)}
          onConfirm={() => {
            setUsuwaneId(null);
            onUsun(usuwana.op.id);
          }}
          onCancel={() => setUsuwaneId(null)}
        />
      )}
    </>
  );
}
