import Pulpit from './Pulpit';
import Zuzycie from './Zuzycie';
import Wydajnosc from './Wydajnosc';

// Moduł Prąd (#170): jeden leniwy fragment aplikacji ze wszystkimi widokami.
const WIDOKI = {
  'prad-pulpit': Pulpit,
  'prad-zuzycie': Zuzycie,
  'prad-wydajnosc': Wydajnosc,
};

export default function Prad({ widok }) {
  const Widok = WIDOKI[widok];
  return <div className="space-y-6"><Widok /></div>;
}
