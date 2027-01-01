export const Pole = ({ etykieta, opcjonalne, pomoc, children }) => (
  <label className="block text-sm font-medium text-gray-700">
    {etykieta}{opcjonalne && <span className="font-normal text-gray-500"> (opcjonalnie)</span>}
    {children}
    {pomoc && <span className="mt-1 block text-xs font-normal text-gray-500">{pomoc}</span>}
  </label>
);
export const Zaznacz = ({ etykieta, pomoc, wartosc, onZmiana }) => (
  <label className="flex items-start gap-3 min-h-11 py-2 text-sm font-medium text-gray-700 text-left">
    <input type="checkbox" checked={wartosc} onChange={(e) => onZmiana(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-indigo-600" />
    <span>{etykieta}{pomoc && <span className="block text-xs font-normal text-gray-500">{pomoc}</span>}</span>
  </label>
);
export const Ostrzezenia = ({ lista }) => lista.length > 0 && (
  <div role="status" className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800 space-y-1">
    {lista.map(u => <p key={u}>{u}</p>)}
    <p>Jeśli wszystko się zgadza, zapisz.</p>
  </div>
);
export const PrzyciskUsun = ({ zapis, onClick }) => (
  <button type="button" disabled={zapis.trwa} onClick={onClick} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>
);
