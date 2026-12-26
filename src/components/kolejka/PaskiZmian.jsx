import { Component, createRef } from 'react';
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
 * O ile zmienia się wysokość pasków, o tyle przewijamy stronę, żeby tabela pod
 * nimi stała na ekranie w miejscu (gdy jest dokąd przewinąć). Klasa, bo tylko
 * getSnapshotBeforeUpdate czyta przewinięcie sprzed zmiany: gdy pasek znika na
 * dole strony, przeglądarka sama je przycina i korekta liczyłaby się dwa razy.
 */
class BezPrzesuwania extends Component {
  pudlo = createRef();

  wysokosc() { return this.pudlo.current.getBoundingClientRect().height; }

  getSnapshotBeforeUpdate() { return { przewiniecie: window.scrollY, wysokosc: this.wysokosc() }; }

  componentDidUpdate(_props, _stan, przed) {
    const roznica = this.wysokosc() - przed.wysokosc;
    if (roznica !== 0) window.scrollTo(0, przed.przewiniecie + roznica);
  }

  render() {
    return (
      <div ref={this.pudlo} role="status" aria-label="Zmiany w kolejce" className="mb-0! [overflow-anchor:none]">
        {this.props.children}
      </div>
    );
  }
}

/** Co zmieniło się w kolejce poza tą listą (#188). */
export default function PaskiZmian({ rozliczone, doszlo, pokazywanie, onUsun, onPokaz }) {
  const n = rozliczone.length;
  const obok = rozliczone.every(tx => tx._rozliczony !== 'niepewne');
  const zPoprawkami = rozliczone.filter(tx => tx._zmieniony).length;
  // Odstęp (pb zamiast marginesu) jest w środku, żeby wchodził w mierzoną wysokość.
  return (
    <BezPrzesuwania>
      {n > 0 && (
        <div className="pb-4">
          <Pasek przycisk="Usuń z listy" onClick={onUsun}>
            {n} {obok
              ? `${odmiana(n, 'operację', 'operacje', 'operacji')} ${coZrobiono(rozliczone)} na innym urządzeniu.`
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
    </BezPrzesuwania>
  );
}
