import { useEffect } from 'react';
import { useRouteError } from 'react-router';
import Button from '../components/Button';
import { logger } from '../utils/logger';

// Nieobsłużony błąd widoku (np. fragment aplikacji nie wczytał się po
// wdrożeniu nowej wersji) — zamiast domyślnego ekranu routera po angielsku.
export default function BladWidoku() {
  const error = useRouteError();
  useEffect(() => { logger.error('App', error); }, [error]);
  return (
    <div role="alert" className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-xl font-semibold text-gray-800">Coś poszło nie tak</h1>
      <p className="text-sm text-gray-600">Nie udało się wyświetlić widoku. Odśwież stronę — adres zostanie ten sam.</p>
      <Button onClick={() => window.location.reload()}>Odśwież</Button>
    </div>
  );
}
