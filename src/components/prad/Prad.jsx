import Podsumowanie from './Podsumowanie';
import Zuzycie from './Zuzycie';
import Wydajnosc from './Wydajnosc';
import Pompa from './Pompa';
import Dziennik from './Dziennik';
import Taryfy from './Taryfy';

// Moduł Prąd (#170): jeden leniwy fragment aplikacji ze wszystkimi widokami.
const WIDOKI = {
  'prad-podsumowanie': Podsumowanie,
  'prad-zuzycie': Zuzycie,
  'prad-wydajnosc': Wydajnosc,
  'prad-pompa': Pompa,
  'prad-dziennik': Dziennik,
  'prad-taryfy': Taryfy,
};

export default function Prad({ widok }) {
  const Widok = WIDOKI[widok];
  return <div className="space-y-6"><Widok /></div>;
}
