import { useState } from 'react';
import Button from '../components/Button';
import { useOdswiezenie } from '../hooks/useOdswiezenie';
import { jestSiec } from '../lib/siec';

const TRESC = {
  true: ['Nie udało się wczytać tego widoku', 'Mogła pojawić się nowa wersja aplikacji. Odśwież stronę, a widok otworzy się pod tym samym adresem.', 'Odśwież'],
  false: ['Brak połączenia z internetem', 'Tego widoku nie ma jeszcze na tym urządzeniu. Otworzy się, gdy wróci połączenie.', 'Spróbuj ponownie'],
};

/** W miejscu widoku, którego pliku nie udało się wczytać (#196). Reszta aplikacji działa. */
export default function BladWczytania({ siec: naStarcie }) {
  const [siec, setSiec] = useState(naStarcie);
  const [sprawdza, setSprawdza] = useState(false);
  const { odswiez, pytanie } = useOdswiezenie();
  const [tytul, opis, przycisk] = TRESC[siec];

  // Bez sieci przeładowanie mogłoby skończyć się ekranem błędu przeglądarki.
  const ponow = async () => {
    setSprawdza(true);
    const jest = await jestSiec();
    setSprawdza(false);
    setSiec(jest);
    if (jest) odswiez();
  };

  return (
    <div role="alert" className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm px-6 py-16 text-center space-y-4">
      <div>
        <p className="font-semibold text-gray-800">{tytul}</p>
        <p className="mt-1 text-sm text-gray-600">{opis}</p>
      </div>
      <Button className="min-h-11" disabled={sprawdza} onClick={ponow}>{sprawdza ? 'Sprawdzanie…' : przycisk}</Button>
      {pytanie}
    </div>
  );
}
