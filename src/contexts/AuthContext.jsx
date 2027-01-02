import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { clearProfileCache, potwierdzAutora } from '../services/api';
import { usunLokalneReguly } from '../lib/lokalneReguly';
import { usunCudzeSlowniki, usunSlowniki } from '../lib/pamiecSlownikow';
import { usunOperacjeUzytkownika } from '../services/offlineQueue';
import { supabase } from '../lib/supabase';
import {
  czyBezTokenu, czySesjaOdrzucona, sesjaBezTokenu, sprawdzOdswiezanie, ustawBezTokenu, zapomnijOdrzucenie,
} from '../lib/odswiezanieTokenu';
import { przeladujStrone } from '../lib/przeladowanie';
import { biezacyUzytkownik, ustawBiezacego, zapiszWylogowanie } from '../lib/wlasciciel';
import { logger } from '../utils/logger';
import { uniewaznijNaSerwerze, usunSesjeZUrzadzenia } from '../lib/wylogowanie';

const AuthContext = createContext(null);

// Tyle czekamy na nowy token, zanim aplikacja otworzy się z zapisanej sesji (#258).
const CZEKAJ_NA_TOKEN_MS = 1500;

function translateAuthError(err, nieznany = null) {
  if (!err) return null;
  const msg = err.message || '';
  if (/invalid login credentials/i.test(msg)) return 'Nieprawidłowy email lub hasło.';
  if (/email not confirmed/i.test(msg)) return 'Email nie został potwierdzony. Sprawdź skrzynkę.';
  if (/user already registered/i.test(msg)) return 'Użytkownik z tym emailem już istnieje.';
  if (/password should be at least/i.test(msg)) return 'Hasło musi mieć co najmniej 8 znaków.';
  if (/rate limit/i.test(msg)) return 'Zbyt wiele prób. Spróbuj ponownie za chwilę.';
  if (/should be different from the old password/i.test(msg)) return 'Nowe hasło musi być inne niż poprzednie.';
  return nieznany ?? (msg || 'Wystąpił błąd logowania.');
}

// Dane poprzedniego użytkownika trzymane w tej karcie i listy zapamiętane na
// urządzeniu (#237). Przy nieudanym odświeżeniu tokenu bez sieci nie jest wołane.
function wyczyscDaneKarty() {
  sessionStorage.clear();
  usunSlowniki();
  clearProfileCache();
}

// Czyje hasło jest właśnie zmieniane z linku (#241). Formularz ma być w każdej karcie
// tej osoby, także po przeładowaniu (#230), które gubi stan i adres. Wspólne dla kart,
// więc znika we wszystkich, gdy któraś ustawi hasło albo zrezygnuje. Porzucone po
// godzinie przestaje obowiązywać.
const ZMIANA_HASLA = 'budzet_zmiana_hasla';
const ZMIANA_HASLA_MS = 60 * 60_000;
function zapamietajZmianeHasla(id) {
  try {
    if (id) localStorage.setItem(ZMIANA_HASLA, JSON.stringify({ id, czas: Date.now() }));
    else localStorage.removeItem(ZMIANA_HASLA);
  } catch {
    // bez pamięci formularz zostaje tylko do przeładowania
  }
}
function czyZmieniaHaslo(id) {
  try {
    const wpis = JSON.parse(localStorage.getItem(ZMIANA_HASLA));
    return wpis?.id === id && Math.abs(Date.now() - wpis.czas) < ZMIANA_HASLA_MS;
  } catch {
    return false;
  }
}

function normalizeUser(supabaseUser) {
  if (!supabaseUser) return null;
  const meta = supabaseUser.user_metadata || {};
  return {
    id: supabaseUser.id,
    email: supabaseUser.email,
    name: meta.display_name || meta.name || supabaseUser.email,
  };
}

export function AuthProvider({ children }) {
  const [session, ustawSesje] = useState(null);
  const [isRecoveringPassword, setIsRecoveringPassword] = useState(false);
  // Zapisy w toku muszą wiedzieć o zmianie konta od razu, nie po renderze.
  // Inna osoba niż poprzednio w tej karcie (także po zalogowaniu w innej):
  // przeładowujemy stronę (#230). To przerywa cały kod poprzedniej sesji,
  // którego nie da się inaczej powstrzymać przed użyciem nowej. Do tego czasu
  // nikt nie jest zalogowany, więc nic nie zostanie zapisane.
  const ostatniRef = useRef(null);
  const [przeladowanie, setPrzeladowanie] = useState(false);
  const setSession = useCallback((nowa, { bezTokenu = false } = {}) => {
    const id = nowa?.user?.id ?? null;
    if (id && ostatniRef.current && id !== ostatniRef.current) {
      ustawBiezacego(null);
      ustawBezTokenu(false);
      wyczyscDaneKarty();
      setPrzeladowanie(true);
      return;
    }
    if (id) {
      ostatniRef.current = id;
      usunCudzeSlowniki(id);
      if (czyZmieniaHaslo(id)) setIsRecoveringPassword(true);
    }
    ustawBezTokenu(Boolean(id) && bezTokenu);
    ustawBiezacego(id, bezTokenu ? null : nowa?.access_token ?? null);
    ustawSesje(nowa);
  }, []);
  // Dopiero po odmontowaniu widoków (isLoading niżej) — inaczej ostrzeżenie
  // kolejki o niezapisanych zmianach pozwoliłoby przerwać przeładowanie.
  useEffect(() => {
    if (przeladowanie) przeladujStrone();
  }, [przeladowanie]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [infoMessage, setInfoMessage] = useState(null);

  useEffect(() => {
    // Supabase puts the recovery token in the URL hash; detect it before the
    // initial getSession() so we can gate the UI on a "set new password" form
    // instead of dropping the user straight into the app.
    if (typeof window !== 'undefined' && window.location.hash.includes('type=recovery')) {
      setIsRecoveringPassword(true);
    }

    // Wygasły token: getSession() czeka na serwer, więc bez sieci otwieramy
    // aplikację z zapisanej sesji (#258). Kończy to pierwsza odpowiedź serwera.
    let zegar;
    const otworzBezTokenu = () => {
      const zapisana = sesjaBezTokenu();
      if (!zapisana) return;
      setSession(zapisana, { bezTokenu: true });
      setIsLoading(false);
    };
    if (navigator.onLine) zegar = setTimeout(otworzBezTokenu, CZEKAJ_NA_TOKEN_MS);
    else otworzBezTokenu();

    const przyjmij = (nowa) => {
      clearTimeout(zegar);
      sprawdzOdswiezanie(); // sesję mogła zmienić inna karta
      if (nowa) {
        zapomnijOdrzucenie();
      } else {
        if (czySesjaOdrzucona()) setSessionExpired(true);
        // Wylogowanie w innej karcie, zanim dotrze jej zdarzenie.
        if (czyBezTokenu()) wyczyscDaneKarty();
      }
      setSession(nowa);
    };

    supabase.auth.getSession().then(({ data }) => {
      // Udany link auth-js usuwa z adresu. Token, który został, nie zadziałał: sesja
      // należy do kogoś, kto był tu wcześniej, i nowe hasło trafiłoby do niego.
      if (window.location.hash.includes('access_token=')) setIsRecoveringPassword(false);
      przyjmij(data.session);
      setIsLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, newSession) => {
      przyjmij(newSession);
      if (event === 'PASSWORD_RECOVERY') {
        zapamietajZmianeHasla(newSession?.user?.id);
        setIsRecoveringPassword(true);
        setError(null);
        setSessionExpired(false);
      } else if (event === 'SIGNED_IN') {
        setError(null);
        setSessionExpired(false);
      } else if (event === 'SIGNED_OUT') {
        // Także wylogowanie w innej karcie.
        wyczyscDaneKarty();
        zapamietajZmianeHasla(null);
        setIsRecoveringPassword(false);
      } else if (event === 'USER_UPDATED') {
        // PASSWORD_RECOVERY dociera do wszystkich kart, a hasło ustawia jedna.
        zapamietajZmianeHasla(null);
        setIsRecoveringPassword(false);
      }
    });
    return () => {
      clearTimeout(zegar);
      sub.subscription.unsubscribe();
    };
  }, [setSession]);

  const signIn = useCallback(async (email, password) => {
    setError(null);
    setInfoMessage(null);
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    if (err) {
      setError(translateAuthError(err));
      return false;
    }
    return true;
  }, []);

  const signUp = useCallback(async (email, password, displayName) => {
    setError(null);
    setInfoMessage(null);
    const { data, error: err } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName || email.split('@')[0] },
        emailRedirectTo: window.location.origin,
      },
    });
    if (err) {
      setError(translateAuthError(err));
      return false;
    }
    // Jeśli email confirmation jest włączony, session będzie null — user musi kliknąć link.
    if (!data.session) {
      setInfoMessage('Sprawdź swoją skrzynkę email, aby potwierdzić rejestrację.');
    }
    return true;
  }, []);

  const resetPassword = useCallback(async (email) => {
    setError(null);
    setInfoMessage(null);
    const { error: err } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}`,
    });
    if (err) {
      setError(translateAuthError(err));
      return false;
    }
    setInfoMessage('Jeśli konto istnieje, wysłaliśmy link do resetu hasła.');
    return true;
  }, []);

  const updatePassword = useCallback(async (newPassword) => {
    setError(null);
    setInfoMessage(null);
    // Hasło tylko dla tego, kto je wpisał: updateUser samo pyta o sesję, a ta
    // po odświeżeniu tokenu może należeć już do kogoś innego.
    const { error: err } = await potwierdzAutora(biezacyUzytkownik())
      .then(() => supabase.auth.updateUser({ password: newPassword }), error => ({ error }));
    if (err) {
      logger.error('AuthContext', 'zmiana hasła nie powiodła się:', err);
      setError(translateAuthError(err, 'Nie udało się zmienić hasła. Spróbuj ponownie.'));
      return false;
    }
    zapamietajZmianeHasla(null);
    setIsRecoveringPassword(false);
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    setInfoMessage('Hasło zostało zmienione.');
    return true;
  }, []);

  // Koniec sesji na tym urządzeniu, od razu i niezależnie od serwera (#200):
  // wszystko znika przed pierwszym `await`, a serwer dowiaduje się w tle.
  // Kilka zapytań naraz może zgłosić to samo wygaśnięcie — serwer wystarczy
  // zawiadomić raz.
  const token = session?.access_token;
  const zawiadomionyRef = useRef(null);
  const zakonczSesje = useCallback(async () => {
    const wygaslyToken = czyBezTokenu(); // serwer i tak by go nie przyjął
    zapomnijOdrzucenie();
    wyczyscDaneKarty();
    zapamietajZmianeHasla(null);
    setSession(null);
    const lokalnie = usunSesjeZUrzadzenia();
    if (!wygaslyToken && token !== zawiadomionyRef.current) {
      zawiadomionyRef.current = token;
      uniewaznijNaSerwerze(token);
    }
    await lokalnie;
  }, [token, setSession]);

  // Najpierw koniec sesji: bez nowego hasła aplikacja nie może się pokazać.
  const cancelPasswordRecovery = useCallback(async () => {
    await zakonczSesje();
    setIsRecoveringPassword(false);
    setError(null);
    setInfoMessage(null);
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, [zakonczSesje]);

  const user = useMemo(() => normalizeUser(session?.user), [session]);

  // „Wyloguj" usuwa też niewysłane zmiany i stare reguły (#215). O tym, co
  // przepadnie, uprzedza wcześniej Aplikacja.
  const userId = user?.id;
  const logout = useCallback(async () => {
    zapiszWylogowanie();
    if (userId) usunOperacjeUzytkownika(userId);
    usunLokalneReguly();
    await zakonczSesje();
  }, [userId, zakonczSesje]);

  // Wygaśnięcie sesji: niewysłane zmiany offline zostają do ponownego zalogowania.
  // Layout effect: słuchacz od razu zna token tej sesji.
  useLayoutEffect(() => {
    const handler = () => {
      setSessionExpired(true);
      zakonczSesje();
    };
    window.addEventListener('auth:session-expired', handler);
    return () => window.removeEventListener('auth:session-expired', handler);
  }, [zakonczSesje]);

  const value = {
    user,
    isAuthenticated: !!session,
    isLoading: isLoading || przeladowanie,
    error,
    setError,
    infoMessage,
    setInfoMessage,
    sessionExpired,
    isRecoveringPassword,
    signIn,
    signUp,
    resetPassword,
    updatePassword,
    cancelPasswordRecovery,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
