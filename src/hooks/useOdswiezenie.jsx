import { useState } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import { poZamknieciuModali } from '../lib/historiaModali';
import { saNiezapisane } from '../lib/niezapisane';
import { przejmijCzekajacy } from '../lib/nowaWersja';
import { przeladujMimoZmian, przeladujStrone } from '../lib/przeladowanie';

/** „Odśwież" na życzenie: pyta, gdy coś by przepadło. `pytanie` trzeba wyrenderować. */
export function useOdswiezenie() {
  const [pyta, setPyta] = useState(false);
  const odswiez = () => {
    if (saNiezapisane()) setPyta(true);
    else przejmijCzekajacy().then(przeladujStrone);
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
        poZamknieciuModali(() => przejmijCzekajacy().then(przeladujMimoZmian));
      }}
    />
  );
  return { odswiez, pytanie };
}
