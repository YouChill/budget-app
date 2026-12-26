import { useState } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import { poZamknieciuModali } from '../lib/historiaModali';
import { niezapisane } from '../lib/niezapisane';
import { przejmijCzekajacy } from '../lib/nowaWersja';
import { przeladujMimoZmian, przeladujStrone } from '../lib/przeladowanie';

/** „Odśwież" na życzenie: pyta, gdy coś by przepadło. `pytanie` trzeba wyrenderować. */
export function useOdswiezenie() {
  const [pyta, setPyta] = useState(false);
  // Czekanie na service workera trwa do 3 s. O to, co zaczęto w tym czasie, też
  // trzeba zapytać (#263); o to, na co już była zgoda, nie.
  const przeladuj = async (jak) => {
    const przedtem = niezapisane();
    await przejmijCzekajacy();
    if (niezapisane().some(z => !przedtem.includes(z))) setPyta(true);
    else jak();
  };
  const odswiez = () => {
    if (niezapisane().length > 0) setPyta(true);
    else przeladuj(przeladujStrone);
  };
  const pytanie = pyta && (
    <ConfirmDialog
      title="Odświeżyć mimo niezapisanych zmian?"
      message="Coś jeszcze nie jest zapisane: wpisane dane, niezatwierdzone poprawki albo zapis, który właśnie trwa. Odświeżenie może to usunąć."
      confirmLabel="Odśwież"
      cancelLabel="Zostań"
      isWarning
      onCancel={() => setPyta(false)}
      onConfirm={() => {
        setPyta(false);
        // Najpierw okno znika z historii, inaczej po odświeżeniu „wstecz" nic by nie robiło.
        poZamknieciuModali(() => przeladuj(przeladujMimoZmian));
      }}
    />
  );
  return { odswiez, pytanie };
}
