import { useState } from 'react';

// Widok wymagający sieci. Bez połączenia nie da się go otworzyć, ale widok już
// otwarty zostaje na ekranie — chwilowy zanik sieci nie może skasować
// niezatwierdzonych zmian w kolejce ani wpisanego formularza.
export default function TylkoOnline({ isOffline, children }) {
  const [otwarty, setOtwarty] = useState(!isOffline);
  if (!isOffline && !otwarty) setOtwarty(true);
  if (otwarty) return children;
  return (
    <div role="status" className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm px-6 py-16 text-center">
      <p className="font-semibold text-gray-800">Niedostępne offline</p>
      <p className="mt-1 text-sm text-gray-500">Ten widok otworzy się po powrocie połączenia.</p>
    </div>
  );
}
