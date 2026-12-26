import { useState } from 'react';
import ModalShell from './ModalShell';
import { Icons } from './Icons';
import { Ostrzezenie } from './BladPobrania';
import { niePobrano } from '../lib/bladPobrania';

const BRAK = [];

// Komponent formularza transakcji. `zPamieci` i `brakuje`: listy ('kategorii',
// 'osób') z ostatniego połączenia albo takie, których w ogóle nie ma (#237).
export default function TransactionForm({ onSubmit, onClose, kategorie, osoby, zPamieci = BRAK, brakuje = BRAK, wczytywanie, isOffline, onPonow, isLoading, editData, niewyslana, przeszkoda }) {
  const isEditMode = !!editData;
  
  const [formData, setFormData] = useState(() => {
    if (editData) {
      // Normalizuj datę do formatu YYYY-MM-DD
      let normalizedDate = editData.data;
      if (editData.data) {
        const d = new Date(editData.data);
        if (!isNaN(d.getTime())) {
          normalizedDate = d.toISOString().split('T')[0];
        }
      }
      return {
        data: normalizedDate,
        typ: editData.typ || 'Wydatek',
        kwota: String(editData.kwota || ''),
        kategoria: editData.kategoria || '',
        podkategoria: editData.podkategoria || '',
        osoba: editData.osoba || '',
        komentarz: editData.komentarz || ''
      };
    }
    return {
      data: new Date().toISOString().split('T')[0],
      typ: 'Wydatek',
      kwota: '',
      kategoria: '',
      podkategoria: '',
      osoba: osoby[0] || '',
      komentarz: ''
    };
  });
  
  // Id nowej transakcji jest stałe, dopóki formularz jest otwarty: zapis, który
  // przerwał limit czasu, mógł dotrzeć, a ponowiony nie doda jej drugi raz (#248).
  const [noweId] = useState(() => (isEditMode ? null : crypto.randomUUID()));
  const [brakOsoby, setBrakOsoby] = useState(false);

  // Osoba usunięta z Ustawień zostaje w swoich transakcjach. Pokazujemy ją jako
  // dodatkową pozycję (#201), także po wybraniu innej — żeby dało się wrócić.
  // Tak samo wybrana osoba, kategoria i podkategoria, którą w trakcie pisania
  // usunięto na innym urządzeniu (#188).
  const [osobaTransakcji] = useState(formData.osoba);
  const osobySpozaListy = [...new Set([isEditMode && osobaTransakcji, formData.osoba])]
    .filter(o => o && !osoby.includes(o));
  // Pusty słownik = osoby się nie wczytały; nie wiemy, czy ją usunięto.
  const usunieta = (osoba) => osoby.length > 0 && osobySpozaListy.includes(osoba);

  // Formularz otwarty bez sieci nie zna jeszcze osób. Domyślną ustawiamy, gdy
  // słownik dojdzie — tylko w nowej transakcji i jeśli żadna nie jest wybrana.
  // Edytowanej bez osoby nie przypisujemy po cichu nikomu (#198).
  if (!isEditMode && !formData.osoba && osoby.length > 0) {
    setFormData(prev => ({ ...prev, osoba: osoby[0] }));
  }

  const dostepneKategorie = kategorie[formData.typ] || {};
  const dostepnePodkategorie = dostepneKategorie[formData.kategoria] || [];
  const zWybrana = (lista, wybrana) => (wybrana && !lista.includes(wybrana) ? [...lista, wybrana] : lista);
  
  // Handler zmiany typu - resetuje kategorię i podkategorię
  const handleTypChange = (typ) => {
    setFormData(prev => ({ 
      ...prev, 
      typ,
      kategoria: '',
      podkategoria: ''
    }));
  };
  
  // Handler zmiany kategorii - resetuje podkategorię
  const handleKategoriaChange = (kategoria) => {
    setFormData(prev => ({ 
      ...prev, 
      kategoria,
      podkategoria: ''
    }));
  };
  
  const handleSubmit = (e) => {
    e.preventDefault();
    if (!formData.kwota || !formData.kategoria) return;
    if (!formData.osoba) {
      setBrakOsoby(true);
      return;
    }
    onSubmit({
      ...formData,
      kwota: parseFloat(formData.kwota),
      ...(noweId ? { id: noweId } : {}),
    });
  };
  
  return (
    <ModalShell onClose={onClose} labelId="transaction-form-title">
      <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 shrink-0">
        <h2 id="transaction-form-title" className="text-xl font-semibold text-gray-800">
          {isEditMode ? 'Edytuj transakcję' : 'Nowa transakcja'}
        </h2>
        <button
          onClick={onClose}
          aria-label="Zamknij formularz"
          className="rounded-full p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
        >
          <Icons.X />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto flex-1">
          {przeszkoda && (
            <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700">{przeszkoda}</p>
          )}
          {niewyslana && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">{niewyslana}</p>
          )}

          {zPamieci.length > 0 && (
            <Ostrzezenie>
              Lista {zPamieci.join(' i ')} jest z ostatniego połączenia i może być nieaktualna.
            </Ostrzezenie>
          )}
          {brakuje.length > 0 && !wczytywanie && (isOffline ? (
            <Ostrzezenie>
              Brak połączenia, a na tym urządzeniu nie ma listy {brakuje.join(' i ')}.
              {!isEditMode && ' Transakcję zapiszesz, gdy wróci połączenie.'}
            </Ostrzezenie>
          ) : (
            <Ostrzezenie onPonow={onPonow}>
              {niePobrano(brakuje)}{!isEditMode && ' Bez tego nie zapiszesz transakcji.'}
            </Ostrzezenie>
          ))}

          {/* Typ transakcji */}
          <div className="flex gap-2">
            {['Wydatek', 'Przychód'].map(typ => (
              <button
                key={typ}
                type="button"
                onClick={() => handleTypChange(typ)}
                className={`flex-1 rounded-xl py-3 px-4 font-medium transition-all ${
                  formData.typ === typ
                    ? typ === 'Wydatek' 
                      ? 'bg-rose-500 text-white shadow-lg shadow-rose-200'
                      : 'bg-emerald-500 text-white shadow-lg shadow-emerald-200'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {typ}
              </button>
            ))}
          </div>
          
          {/* Data i kwota */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="min-w-0 overflow-hidden">
              <label htmlFor="transaction-date" className="block text-sm font-medium text-gray-600 mb-2">Data</label>
              <input
                id="transaction-date"
                type="date"
                value={formData.data}
                onChange={e => setFormData(prev => ({ ...prev, data: e.target.value }))}
                className="w-full min-w-0 rounded-xl border border-gray-200 px-3 py-3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none transition-all"
                required
              />
            </div>
            <div>
              <label htmlFor="transaction-amount" className="block text-sm font-medium text-gray-600 mb-2">Kwota (PLN)</label>
              <input
                id="transaction-amount"
                type="number"
                step="0.01"
                min="0"
                placeholder="0.00"
                value={formData.kwota}
                onChange={e => setFormData(prev => ({ ...prev, kwota: e.target.value }))}
                className="w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none transition-all"
                required
              />
            </div>
          </div>
          
          {/* Kategoria i podkategoria */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="transaction-category" className="block text-sm font-medium text-gray-600 mb-2">Kategoria</label>
              <select
                id="transaction-category"
                value={formData.kategoria}
                onChange={e => handleKategoriaChange(e.target.value)}
                className="w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none transition-all bg-white"
                required
              >
                <option value="">Wybierz...</option>
                {zWybrana(Object.keys(dostepneKategorie), formData.kategoria).map(kat => (
                  <option key={kat} value={kat}>{kat}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="transaction-subcategory" className="block text-sm font-medium text-gray-600 mb-2">Podkategoria</label>
              <select
                id="transaction-subcategory"
                value={formData.podkategoria}
                onChange={e => setFormData(prev => ({ ...prev, podkategoria: e.target.value }))}
                className="w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none transition-all bg-white"
                disabled={!formData.kategoria}
              >
                <option value="">Wybierz...</option>
                {zWybrana(dostepnePodkategorie, formData.podkategoria).map(pod => (
                  <option key={pod} value={pod}>{pod}</option>
                ))}
              </select>
            </div>
          </div>
          
          {!brakuje.includes('kategorii') && Object.keys(dostepneKategorie).length === 0 && (
            <p className="text-sm text-amber-700">
              Nie ma żadnej kategorii typu „{formData.typ}”. Kategorie dodaje się w Ustawieniach.
            </p>
          )}

          {/* Osoba */}
          <div>
            <label className="block text-sm font-medium text-gray-600 mb-2">Osoba</label>
            <div className="flex flex-wrap gap-2">
              {[...osoby, ...osobySpozaListy].map(osoba => (
                <button
                  key={osoba}
                  type="button"
                  onClick={() => setFormData(prev => ({ ...prev, osoba }))}
                  className={`flex-1 rounded-xl py-3 px-4 font-medium transition-all ${
                    formData.osoba === osoba
                      ? 'bg-indigo-500 text-white shadow-lg shadow-indigo-200'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {osoba}
                  {usunieta(osoba) && <>{' '}<span className="block text-xs font-normal">spoza listy</span></>}
                </button>
              ))}
            </div>
            {usunieta(formData.osoba) && (
              <p className="mt-2 text-sm text-amber-700">
                Osoby „{formData.osoba}” nie ma już na liście w Ustawieniach. Jeśli nie wybierzesz innej, zostanie przy tej transakcji.
              </p>
            )}
            {!formData.osoba && (brakOsoby ? (
              <p key="blad" role="alert" className="mt-2 text-sm text-rose-600">
                {osoby.length > 0
                  ? 'Wybierz osobę, żeby zapisać transakcję.'
                  : 'Transakcja musi mieć osobę. Dodaj ją w Ustawieniach → Osoby albo poczekaj na połączenie z siecią.'}
              </p>
            ) : isEditMode && (
              <p key="podpowiedz" className="mt-2 text-sm text-amber-700">
                Ta transakcja nie ma osoby. Wybierz ją przed zapisaniem.
              </p>
            ))}
          </div>
          
          {/* Komentarz */}
          <div>
            <label htmlFor="transaction-comment" className="block text-sm font-medium text-gray-600 mb-2">Komentarz (opcjonalnie)</label>
            <input
              id="transaction-comment"
              type="text"
              placeholder="np. zakupy w Biedronce"
              value={formData.komentarz}
              onChange={e => setFormData(prev => ({ ...prev, komentarz: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none transition-all"
            />
          </div>
          
          {/* Przycisk */}
          <button
            type="submit"
            disabled={isLoading || !formData.kwota || !formData.kategoria}
            className="w-full rounded-xl bg-gradient-to-r from-indigo-500 to-purple-600 py-4 font-semibold text-white shadow-lg shadow-indigo-200 hover:shadow-xl hover:shadow-indigo-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <><Icons.Loader /> Zapisywanie...</>
            ) : isEditMode ? (
              <><Icons.Edit /> Zapisz zmiany</>
            ) : (
              <><Icons.Plus /> Dodaj transakcję</>
            )}
          </button>
      </form>
    </ModalShell>
  );
}
