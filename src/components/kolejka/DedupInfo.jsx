const formatZl = (n) =>
  `${Math.abs(Number(n)).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;

/**
 * Odznaka parowania pod opisem wiersza kolejki + wybór dla możliwego
 * duplikatu wpisu ręcznego („To ten sam wpis" = dołącz dowód do wpisu).
 */
export default function DedupInfo({ dedup, disabled, onChange }) {
  const { status } = dedup;
  const badge = 'inline-block text-[11px] leading-tight px-2 py-0.5 rounded-full border mt-1 mr-1';

  // Zwykle jest jeden; kilka, gdy kwota pasuje do paru faktur, których wydatki czekają na bank.
  const reczne = dedup.reczne ?? [];
  const opisz = (t) => `${t.data}: ${t.komentarz || t.kategoria} ${formatZl(t.kwota)}`;
  const wartosc = dedup.wybrana === false ? 'pomin' : dedup.akcja !== 'dolacz' ? 'nowa'
    : dedup.czekajacy && dedup.dolaczDo === dedup.czekajacy.id ? 'faktura'
    : dedup.dolaczDo === reczne[0]?.id ? 'dolacz' : `dolacz:${dedup.dolaczDo}`;
  return (
    <div>
      {status === 'polaczona' && dedup.zobowiazanie && (
        <span className={`${badge} bg-emerald-50 border-emerald-200 text-emerald-700`}>
          Faktura {dedup.zobowiazanie.kontrahent} {dedup.zobowiazanie.dokument}
          {dedup.udzial && ` · udział ${dedup.udzial}`}
        </span>
      )}
      {dedup.czekajacy && wartosc === 'faktura' && (
        <p className="mt-1 text-[11px] text-gray-500">
          Wydatek z tej faktury już jest ({formatZl(dedup.czekajacy.kwota)}). Zatwierdzenie zmieni tylko jego datę z {dedup.czekajacy.data} na datę z wyciągu.
        </p>
      )}
      {status === 'do_weryfikacji' && (
        <span
          className={`${badge} bg-amber-50 border-amber-200 text-amber-700`}
          title={dedup.kandydaci.map(z => `${z.kontrahent} ${z.dokument}`).join(', ')}
        >
          Do weryfikacji: {dedup.powod === 'inna_kwota'
            ? `inna kwota niż na fakturze: ${dedup.kandydaci.map(z => `${z.kontrahent} ${z.dokument}`).join(', ')}`
            : dedup.powod === 'czeka_faktura' ? 'ta sama kwota co na fakturze, której wydatek czeka na bank'
            : dedup.kandydaci.length === 1
            ? `może to ${dedup.kandydaci[0].kontrahent} ${dedup.kandydaci[0].dokument}`
            : `${dedup.kandydaci.length} faktury o tej kwocie`}
        </span>
      )}
      {reczne.length > 0 && (
        <div className="mt-1">
          <span className={`${badge} bg-orange-50 border-orange-200 text-orange-700`}>
            {reczne.length === 1 ? <>Możliwy duplikat wpisu z {opisz(reczne[0])}</> : `Możliwe duplikaty: ${reczne.length}, wybierz właściwy`}
          </span>
          <select
            disabled={disabled}
            aria-label="Co zrobić z możliwym duplikatem"
            value={wartosc}
            onChange={e => {
              const v = e.target.value;
              if (v === 'pomin') onChange({ wybrana: false });
              else if (v === 'nowa') onChange({ wybrana: true, wybrano: true, akcja: 'nowa', dolaczDo: null });
              else if (v === 'faktura') onChange({ wybrana: true, akcja: 'dolacz', dolaczDo: dedup.czekajacy.id });
              else onChange({ wybrana: true, akcja: 'dolacz', dolaczDo: v === 'dolacz' ? reczne[0].id : v.slice('dolacz:'.length) });
            }}
            className="mt-1 max-w-full border border-gray-200 rounded-lg px-2 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-300 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-wait"
          >
            {dedup.czekajacy && <option value="faktura">Dołącz do wydatku z faktury</option>}
            <option value="nowa">Dodaj jako nową</option>
            {reczne.map((t, i) => (
              <option key={t.id} value={i ? `dolacz:${t.id}` : 'dolacz'}>
                To ten sam wpis{reczne.length > 1 ? ` (${opisz(t)})` : ''} — tylko zapisz dowód
              </option>
            ))}
            <option value="pomin">Pomiń wiersz</option>
          </select>
        </div>
      )}
    </div>
  );
}
