import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock api module before importing offlineQueue
vi.mock('../api', () => ({
  processOfflineOperation: vi.fn(),
}));

import { ZAJETA, addToQueue, czekajacaWersja, zCzekajacymi, zapiszEdycje, getQueuedOperations, processQueue, saDoWyslania, usunOperacjeUzytkownika, usunZmiane } from '../offlineQueue';
import { processOfflineOperation } from '../api';
import { wlaczBlokady } from '../../test/blokady';

wlaczBlokady();

describe('offlineQueue', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
  });

  // ─── addToQueue ─────────────────────────────────────────────────────────────

  describe('addToQueue', () => {
    it('dodaje operację addTransakcja do kolejki', () => {
      addToQueue({ action: 'addTransakcja', payload: { transakcja: { data: '2026-01-01', kwota: 100 } } });
      const queue = getQueuedOperations();
      expect(queue).toHaveLength(1);
      expect(queue[0].action).toBe('addTransakcja');
    });

    it('dodaje operację updateTransakcja do kolejki', () => {
      addToQueue({ action: 'updateTransakcja', payload: { id: '1', transakcja: {} } });
      const queue = getQueuedOperations();
      expect(queue[0].action).toBe('updateTransakcja');
    });

    it('dodaje operację deleteTransakcja do kolejki', () => {
      addToQueue({ action: 'deleteTransakcja', payload: { id: '1' } });
      const queue = getQueuedOperations();
      expect(queue[0].action).toBe('deleteTransakcja');
    });

    it('generuje unikalny id dla każdej operacji', () => {
      addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } });
      addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } });
      const queue = getQueuedOperations();
      expect(queue[0].id).not.toBe(queue[1].id);
    });

    it('zapisuje timestamp dla każdej operacji', () => {
      const before = Date.now();
      addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } });
      const after = Date.now();
      const queue = getQueuedOperations();
      expect(queue[0].timestamp).toBeGreaterThanOrEqual(before);
      expect(queue[0].timestamp).toBeLessThanOrEqual(after);
    });

    it('zwraca aktualną kolejkę po dodaniu', () => {
      const result = addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } });
      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(1);
    });

    it('rzuca błąd dla nieznanej akcji', () => {
      expect(() =>
        addToQueue({ action: 'sendEmail', payload: {} })
      ).toThrow('Nieznana operacja offline: sendEmail');
    });

    it('rzuca błąd gdy brak action', () => {
      expect(() =>
        addToQueue({ payload: {} })
      ).toThrow('Nieznana operacja offline');
    });

    it('rzuca błąd gdy action jest null', () => {
      expect(() =>
        addToQueue({ action: null, payload: {} })
      ).toThrow();
    });

    it('rzuca błąd gdy brak payload', () => {
      expect(() =>
        addToQueue({ action: 'addTransakcja' })
      ).toThrow('Operacja offline bez danych (payload)');
    });

    it('rzuca błąd gdy operation jest null', () => {
      expect(() => addToQueue(null)).toThrow();
    });

    it('zachowuje kolejność dodawania operacji', () => {
      addToQueue({ action: 'addTransakcja', payload: { transakcja: { kwota: 10 } } });
      addToQueue({ action: 'deleteTransakcja', payload: { id: '99' } });
      addToQueue({ action: 'updateTransakcja', payload: { id: '1', transakcja: {} } });
      const queue = getQueuedOperations();
      expect(queue[0].action).toBe('addTransakcja');
      expect(queue[1].action).toBe('deleteTransakcja');
      expect(queue[2].action).toBe('updateTransakcja');
    });
  });

  // ─── getQueuedOperations ────────────────────────────────────────────────────

  describe('getQueuedOperations', () => {
    it('zwraca pustą tablicę gdy brak operacji', () => {
      expect(getQueuedOperations()).toEqual([]);
    });

    it('zwraca wszystkie dodane operacje', () => {
      addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } });
      addToQueue({ action: 'deleteTransakcja', payload: { id: '1' } });
      expect(getQueuedOperations()).toHaveLength(2);
    });

    it('zwraca pustą tablicę gdy localStorage zawiera uszkodzone dane', () => {
      localStorage.setItem('budget_offline_queue', 'invalid-json{{{');
      expect(getQueuedOperations()).toEqual([]);
    });
  });

  // ─── processQueue ───────────────────────────────────────────────────────────

  const blad = (httpStatus, inne = {}) => Object.assign(new Error('x'), { httpStatus, ...inne });
  const dodaj = (id, inne = {}) => addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { id, kwota: 1 } }, ...inne });
  const zmien = (id, inne = {}) => addToQueue({ action: 'updateTransakcja', userId: 'A', payload: { id, transakcja: { kwota: 2 } }, ...inne });
  const skasuj = (id, inne = {}) => addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: { id }, ...inne });
  const nr = (op) => op.payload.id ?? op.payload.transakcja.id;
  const wyslane = () => processOfflineOperation.mock.calls.map(([op]) => `${op.action.slice(0, 3)} ${nr(op)}`);
  const stan = () => getQueuedOperations('A').map(op => [nr(op), op.blad, op.attempts]);
  // Odpowiada błędem tylko na wskazane transakcje.
  const zawodzi = (bledy) => processOfflineOperation.mockImplementation(async (op) => {
    if (bledy[nr(op)]) throw bledy[nr(op)];
    return { success: true };
  });

  describe('processQueue', () => {
    it('pusta kolejka: nic nie robi', async () => {
      expect(await processQueue('A')).toEqual({ succeeded: 0, failed: 0, ponowic: false, zajeta: false });
      expect(saDoWyslania('A')).toBe(false);
    });

    it('wysyła po kolei i usuwa każdą od razu po sukcesie', async () => {
      dodaj('1'); zmien('2'); skasuj('3');
      const zostawalo = [];
      processOfflineOperation.mockImplementation(async () => { zostawalo.push(getQueuedOperations('A').length); });
      expect(await processQueue('A')).toMatchObject({ succeeded: 3, failed: 0, ponowic: false });
      expect(zostawalo).toEqual([3, 2, 1]);
      expect(localStorage.getItem('budget_offline_queue')).toBeNull();
    });

    it.each([
      [0, 'siec'], [500, 'serwer'], [503, 'serwer'], [408, 'serwer'], [429, 'limit'],
    ])('status %i jest przejściowy: zostaje na zawsze i sam się ponawia', async (status, przyczyna) => {
      dodaj('1');
      zawodzi({ 1: blad(status) });
      for (let i = 0; i < 6; i++) expect(await processQueue('A')).toMatchObject({ failed: 1, ponowic: true });
      expect(stan()).toEqual([['1', przyczyna, 6]]);
      expect(saDoWyslania('A')).toBe(true);
    });

    it('401 zostaje bez zużytej próby i kończy wysyłkę', async () => {
      dodaj('1'); dodaj('2');
      zawodzi({ 1: blad(401, { brakSesji: true }) });
      expect(await processQueue('A')).toMatchObject({ succeeded: 0, failed: 0, ponowic: true });
      expect(stan()).toEqual([['1', 'sesja', undefined], ['2', undefined, undefined]]);
    });

    it.each([
      [400, 'dane'], [422, 'dane'], [403, 'uprawnienia'], [404, 'brak'], [409, 'konflikt'], [undefined, 'nieznany'],
    ])('status %s to odmowa: czeka na użytkownika, próbuje jej tylko „Wyślij ponownie"', async (status, przyczyna) => {
      dodaj('1');
      zawodzi({ 1: blad(status) });
      expect(await processQueue('A')).toMatchObject({ failed: 1, ponowic: false });
      expect(saDoWyslania('A')).toBe(false);
      await processQueue('A');
      expect(processOfflineOperation).toHaveBeenCalledTimes(1);
      expect(stan()).toEqual([['1', przyczyna, 1]]);

      expect(saDoWyslania('A', { wszystkie: true })).toBe(true);
      processOfflineOperation.mockResolvedValue({ success: true });
      expect(await processQueue('A', { wszystkie: true })).toMatchObject({ succeeded: 1 });
      expect(stan()).toEqual([]);
    });

    it('nieudane dodanie wstrzymuje edycję i usunięcie tej transakcji, ale nie inne', async () => {
      dodaj('1'); zmien('1'); skasuj('1'); dodaj('2');
      zawodzi({ 1: blad(500) });
      await processQueue('A');
      expect(wyslane()).toEqual(['add 1', 'add 2']);
      expect(stan().map(([id]) => id)).toEqual(['1', '1', '1']);

      processOfflineOperation.mockClear();
      zawodzi({});
      await processQueue('A');
      expect(wyslane()).toEqual(['add 1', 'upd 1', 'del 1']);
    });

    it.each([['automatyczna', false], ['„Wyślij ponownie"', true]])('odrzucone dodanie wstrzymuje edycję i usunięcie z tej samej wysyłki (%s)', async (_, wszystkie) => {
      dodaj('1'); zmien('1'); skasuj('1'); dodaj('2');
      processOfflineOperation.mockImplementation(async (op) => {
        if (op.action === 'addTransakcja' && nr(op) === '1') throw blad(422);
      });
      await processQueue('A', { wszystkie });
      expect(wyslane()).toEqual(['add 1', 'add 2']);
      expect(stan()).toEqual([['1', 'dane', 1], ['1', undefined, undefined], ['1', undefined, undefined]]);
    });

    it('odrzucona edycja wstrzymuje następną tej samej transakcji', async () => {
      zmien('1');
      zawodzi({ 1: blad(400) });
      await processQueue('A');
      zmien('1');
      expect(saDoWyslania('A')).toBe(false);
      await processQueue('A');
      expect(processOfflineOperation).toHaveBeenCalledTimes(1);
    });

    it('trzy błędy serwera pod rząd kończą wysyłkę, a następna zaczyna od pominiętych', async () => {
      ['1', '2', '3', '4', '5'].forEach(id => dodaj(id));
      zawodzi({ 1: blad(500), 2: blad(500), 3: blad(500) });
      await processQueue('A');
      expect(wyslane()).toEqual(['add 1', 'add 2', 'add 3']);
      processOfflineOperation.mockClear();
      await processQueue('A');
      expect(wyslane()).toEqual(['add 4', 'add 5', 'add 1', 'add 2', 'add 3']);
    });

    it.each([0, 429])('status %i kończy wysyłkę od razu', async (status) => {
      dodaj('1'); dodaj('2');
      zawodzi({ 1: blad(status) });
      await processQueue('A');
      expect(wyslane()).toEqual(['add 1']);
    });

    it('stary wpis z licznikiem prób działa; dodanie bez id dostaje stałe id przed wysłaniem', async () => {
      localStorage.setItem('budget_offline_queue', JSON.stringify([
        { action: 'addTransakcja', payload: { action: 'addTransakcja', transakcja: { kwota: 3 } }, id: 'offline_1', timestamp: 1, attempts: 2 },
      ]));
      processOfflineOperation.mockRejectedValue(blad(0));
      await processQueue('A');
      await processQueue('A');
      const ids = processOfflineOperation.mock.calls.map(([op]) => op.payload.transakcja.id);
      expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(ids[1]).toBe(ids[0]);
      expect(getQueuedOperations('A')[0]).toMatchObject({ id: 'offline_1', attempts: 4, blad: 'siec' });
    });
  });

  describe('edycja transakcji, której już nie ma, a za nią jej usunięcie (#253)', () => {
    // Transakcji 1 nie ma w bazie: edycja dostaje odmowę, a usunięcie się udaje.
    const nieMa1 = (inne = {}) => processOfflineOperation.mockImplementation(async (op) => {
      const klucz = `${op.action.slice(0, 3)} ${nr(op)}`;
      if (inne[klucz]) throw inne[klucz];
      if (klucz === 'upd 1') throw Object.assign(new Error('x'), { brakTransakcji: true });
      return { success: true };
    });

    it.each([['jedna edycja', 1], ['kilka edycji', 2]])('%s: wszystko załatwione, bez błędu', async (_, ile) => {
      for (let i = 0; i < ile; i++) zmien('1');
      skasuj('1'); dodaj('2');
      nieMa1();
      expect(await processQueue('A')).toEqual({ succeeded: 2, failed: 0, ponowic: false, zajeta: false });
      expect(stan()).toEqual([]);
    });

    it('usunięcie dopisane po odmowie wysyła się samo', async () => {
      zmien('1');
      nieMa1();
      await processQueue('A');
      expect(stan()).toEqual([['1', 'usunieta', 1]]);
      expect(saDoWyslania('A')).toBe(false);
      skasuj('1');
      expect(saDoWyslania('A')).toBe(true);
      await processQueue('A');
      expect(stan()).toEqual([]);
    });

    it('sama edycja zostaje i czeka na użytkownika, także gdy czeka usunięcie innej transakcji', async () => {
      zmien('1'); skasuj('2');
      nieMa1();
      expect(await processQueue('A')).toMatchObject({ succeeded: 1, failed: 1 });
      expect(stan()).toEqual([['1', 'usunieta', 1]]);
      expect(saDoWyslania('A')).toBe(false);
    });

    it('dwie edycje bez usunięcia: pierwsza odrzucona nadal wstrzymuje drugą', async () => {
      zmien('1'); zmien('1');
      nieMa1();
      await processQueue('A');
      expect(wyslane()).toEqual(['upd 1']);
      expect(stan()).toHaveLength(2);
      expect(saDoWyslania('A')).toBe(false);
    });

    it('usunięcie innej osoby się nie liczy', async () => {
      zmien('1'); skasuj('1', { userId: 'B' });
      nieMa1();
      await processQueue('A');
      expect(stan()).toEqual([['1', 'usunieta', 1]]);
      expect(getQueuedOperations('B')).toHaveLength(1);
    });

    it.each([[400, 'dane'], [403, 'uprawnienia'], [404, 'brak'], [409, 'konflikt']])('odmowa z innego powodu (%i) nadal wstrzymuje usunięcie', async (status, przyczyna) => {
      zmien('1'); skasuj('1');
      nieMa1({ 'upd 1': blad(status) });
      await processQueue('A');
      expect(stan()).toEqual([['1', przyczyna, 1], ['1', undefined, undefined]]);
      expect(saDoWyslania('A')).toBe(false);
    });

    it('nieudane usunięcie: zostają obie, a przejściowe się ponawia', async () => {
      zmien('1'); skasuj('1');
      nieMa1({ 'del 1': blad(500) });
      expect(await processQueue('A')).toMatchObject({ succeeded: 0, failed: 1, ponowic: true });
      expect(stan()).toEqual([['1', 'usunieta', 1], ['1', 'serwer', 1]]);
      expect(saDoWyslania('A')).toBe(true);
      nieMa1();
      await processQueue('A');
      expect(stan()).toEqual([]);
    });

    it('odrzucone usunięcie: zostają obie i nic nie ponawia się w kółko', async () => {
      zmien('1'); skasuj('1');
      nieMa1({ 'del 1': blad(403) });
      expect(await processQueue('A')).toMatchObject({ failed: 1, ponowic: false });
      expect(stan()).toHaveLength(2);
      expect(saDoWyslania('A')).toBe(false);
    });
  });

  describe('jedna wysyłka naraz', () => {
    it('w tej samej karcie: druga i usuwanie czekają', async () => {
      dodaj('1');
      let zwolnij;
      processOfflineOperation.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
      const pierwsza = processQueue('A');
      await vi.waitFor(() => expect(zwolnij).toBeTypeOf('function'));
      expect(await processQueue('A')).toMatchObject({ zajeta: true });
      expect(await usunZmiane(getQueuedOperations('A')[0].id, 'A')).toBe(ZAJETA);
      zwolnij();
      expect(await pierwsza).toMatchObject({ succeeded: 1, zajeta: false });
      expect(processOfflineOperation).toHaveBeenCalledTimes(1);
    });

    it('blokadę ma inna karta: nic nie wysyła', async () => {
      dodaj('1');
      const request = vi.fn(async (_nazwa, _opcje, fn) => fn(null));
      vi.stubGlobal('navigator', { locks: { request } });
      expect(await processQueue('A')).toMatchObject({ succeeded: 0, zajeta: true });
      vi.unstubAllGlobals();
      expect(request).toHaveBeenCalledWith(expect.any(String), { ifAvailable: true }, expect.any(Function));
      expect(processOfflineOperation).not.toHaveBeenCalled();
      expect(stan()).toHaveLength(1);
    });

    it('przeglądarka odmawia blokady: zmiany i tak wychodzą (#250)', async () => {
      dodaj('1');
      vi.stubGlobal('navigator', { locks: { request: async () => { throw new DOMException('nie', 'SecurityError'); } } });
      expect(await processQueue('A')).toMatchObject({ succeeded: 1, zajeta: false });
      vi.unstubAllGlobals();
      expect(stan()).toEqual([]);
    });
  });

  it('błąd samej wysyłki pod blokadą nie uruchamia jej drugi raz', async () => {
    dodaj('1');
    dodaj('2');
    processOfflineOperation.mockResolvedValue({ success: true });
    await expect(processQueue('A', { poKazdej: () => { throw new Error('x'); } })).rejects.toThrow('x');
    expect(wyslane()).toHaveLength(1);
  });

  describe('bez Web Locks: dwie karty na jednej kolejce (#250)', () => {
    const KLUCZ = 'budget_offline_queue_wysyla';
    beforeEach(() => { delete navigator.locks; });
    afterEach(() => {
      wlaczBlokady();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('bez crypto.randomUUID (Safari sprzed 15.4): wysyłka i edycja działają', async () => {
      vi.stubGlobal('crypto', {});
      zmien('1');
      const podstawa = czekajacaWersja('A', '1').wersja;
      expect(await zapiszEdycje({ userId: 'A', id: '1', transakcja: { kwota: 3 }, podstawa })).toBe('zapisana');
      expect(await processQueue('A')).toMatchObject({ succeeded: 1 });
    });

    it('wpis drugiej karty dociera z opóźnieniem: i tak wysyła tylko jedna', async () => {
      const inna = await drugaKarta();
      const atrapy = new Set([processOfflineOperation, inna.wysyla]);
      for (const f of atrapy) f.mockResolvedValue({ success: true });
      zmien('1');
      const czytaj = Storage.prototype.getItem;
      const od = performance.now();
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function getItem(klucz) {
        return klucz === KLUCZ && performance.now() - od < 200 ? null : czytaj.call(this, klucz);
      });
      const wyniki = await Promise.all([processQueue('A'), inna.processQueue('A')]);
      expect(wyniki.map(w => w.zajeta).sort()).toEqual([false, true]);
      expect([...atrapy].flatMap(f => f.mock.calls)).toHaveLength(1);
    });

    it('termin odnawia się przed każdą operacją', async () => {
      zmien('1');
      zmien('2');
      let teraz = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => teraz);
      const zostalo = [];
      processOfflineOperation.mockImplementation(async () => {
        zostalo.push(JSON.parse(localStorage.getItem(KLUCZ)).do - teraz);
        teraz += 50_000;
        return { success: true };
      });
      await processQueue('A');
      expect(zostalo).toEqual([120_000, 120_000]);
    });

    // Druga karta = osobna kopia modułu na tym samym localStorage.
    const drugaKarta = async () => {
      vi.resetModules();
      const karta = await import('../offlineQueue');
      return { ...karta, wysyla: (await import('../api')).processOfflineOperation };
    };

    it('obudzone naraz: wysyła jedna, każdą zmianę raz', async () => {
      const inna = await drugaKarta();
      const atrapy = new Set([processOfflineOperation, inna.wysyla]);
      for (const f of atrapy) f.mockImplementation(() => new Promise(r => setTimeout(r, 5, { success: true })));
      zmien('1');
      zmien('1');
      const wyniki = await Promise.all([processQueue('A'), inna.processQueue('A')]);
      expect(wyniki.map(w => w.zajeta).sort()).toEqual([false, true]);
      expect([...atrapy].flatMap(f => f.mock.calls)).toHaveLength(2);
      expect(localStorage.getItem(KLUCZ)).toBeNull();
    });

    it('edycja w trakcie wysyłki z innej karty staje za wysyłaną, zamiast ją zastąpić', async () => {
      zmien('1');
      const podstawa = czekajacaWersja('A', '1').wersja;
      let zwolnij;
      processOfflineOperation.mockReturnValueOnce(new Promise(ok => { zwolnij = ok; }));
      const wysylka = processQueue('A');
      await vi.waitFor(() => expect(processOfflineOperation).toHaveBeenCalledTimes(1));
      const inna = await drugaKarta();
      expect(await inna.zapiszEdycje({ userId: 'A', id: '1', transakcja: { kwota: 3 }, podstawa })).toBe('zapisana');
      expect(stan()).toHaveLength(2);
      zwolnij();
      await wysylka;
      expect(getQueuedOperations('A').map(op => op.payload.transakcja.kwota)).toEqual([3]);
    });

    it.each([
      ['zamknięta karta: termin minął', -1],
      ['zegar cofnięty: termin niemożliwie daleki', 3600_000],
    ])('%s, więc wysyła', async (_, za) => {
      localStorage.setItem(KLUCZ, JSON.stringify({ id: 'inna', do: Date.now() + za }));
      dodaj('1');
      expect(await processQueue('A')).toMatchObject({ succeeded: 1, zajeta: false });
    });

    it('karta, której kolejkę przejęto w czasie uśpienia, nie wysyła dalej', async () => {
      zmien('1');
      zmien('2');
      processOfflineOperation.mockImplementation(async () => {
        localStorage.setItem(KLUCZ, JSON.stringify({ id: 'inna', do: Date.now() + 30_000 }));
        return { success: true };
      });
      expect(await processQueue('A')).toMatchObject({ succeeded: 1, ponowic: true });
      expect(JSON.parse(localStorage.getItem(KLUCZ)).id).toBe('inna');
    });
  });

  it('wpisy bez id wysyłają się wszystkie, a nieudany zostaje (#250)', async () => {
    const wpis = (id) => ({ action: 'updateTransakcja', userId: 'A', payload: { id, transakcja: { kwota: 2 } } });
    localStorage.setItem('budget_offline_queue', JSON.stringify([wpis('1'), wpis('2'), wpis('3')]));
    zawodzi({ 2: blad(400) });
    await processQueue('A');
    expect(wyslane()).toEqual(['upd 1', 'upd 2', 'upd 3']);
    expect(stan().map(([id]) => id)).toEqual(['2']);
  });

  describe('zapiszEdycje — edycja transakcji z czekającą zmianą (#249)', () => {
    const v = (kwota) => ({ kategoria: 'Dom', kwota });
    const edycja = (kwota, inne) => addToQueue({ action: 'updateTransakcja', userId: 'A', payload: { id: '1', transakcja: v(kwota) }, ...inne });
    const zapisz = (kwota, podstawa) => zapiszEdycje({ userId: 'A', id: '1', transakcja: v(kwota), podstawa, przed: { id: '1', data: '2026-01-01', kwota: 0 } });
    const kwoty = () => getQueuedOperations('A').map(op => `${op.action.slice(0, 3)} ${op.payload.transakcja?.kwota}`);

    it('zastępuje ostatnią edycję i zdejmuje jej odmowę, więc wychodzi sama', async () => {
      edycja(1, { przed: { id: '1', kwota: 0 } });
      zawodzi({ 1: blad(400) });
      await processQueue('A');
      expect(saDoWyslania('A')).toBe(false);
      const { id } = getQueuedOperations('A')[0];
      expect(await zapisz(2, v(1))).toBe('zapisana');
      expect(getQueuedOperations('A')).toEqual([expect.objectContaining({ id, przed: { id: '1', kwota: 0 }, payload: expect.objectContaining({ transakcja: v(2) }) })]);
      expect(stan()).toEqual([['1', undefined, undefined]]);
      expect(saDoWyslania('A')).toBe(true);
    });

    it('kilka czekających edycji: zastępuje tylko ostatnią', async () => {
      edycja(1); edycja(2);
      expect(czekajacaWersja('A', '1')).toEqual({ wersja: v(2) });
      await zapisz(3, v(2));
      expect(kwoty()).toEqual(['upd 1', 'upd 3']);
    });

    it('czekającego dodania nie podmienia', async () => {
      addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { id: '1', ...v(1) } } });
      await zapisz(2, { id: '1', ...v(1) });
      expect(kwoty()).toEqual(['add 1', 'upd 2']);
      expect(getQueuedOperations('A')[1].przed).toEqual({ id: '1', data: '2026-01-01', kategoria: 'Dom', kwota: 1 });
      // Następna edycja zastępuje już tę edycję.
      await zapisz(3, v(2));
      expect(kwoty()).toEqual(['add 1', 'upd 3']);
    });

    it.each([['w tej karcie', false], ['w innej karcie', true]])('w trakcie wysyłki (%s) staje za wysyłaną', async (_, innaKarta) => {
      edycja(1);
      let zwolnij;
      let pierwsza;
      if (innaKarta) {
        vi.stubGlobal('navigator', { locks: { request: async (_n, _o, fn) => fn(null) } });
      } else {
        processOfflineOperation.mockReturnValueOnce(new Promise(ok => { zwolnij = ok; }));
        pierwsza = processQueue('A');
        await vi.waitFor(() => expect(zwolnij).toBeTypeOf('function'));
      }
      expect(await zapisz(2, v(1))).toBe('zapisana');
      vi.unstubAllGlobals();
      expect(kwoty()).toEqual(['upd 1', 'upd 2']);
      if (pierwsza) {
        zwolnij();
        await pierwsza;
        expect(kwoty()).toEqual(['upd 2']);
      }
    });

    it.each([
      ['wysłana, zanim zapisano', () => {}, 'brak'],
      ['czeka już usunięcie', () => { edycja(1); skasuj('1'); }, 'usuwana'],
      ['zmieniona w innej karcie', () => edycja(9), 'inna'],
      ['zmiana innej osoby', () => edycja(1, { userId: 'B' }), 'brak'],
    ])('%s: nic nie zapisuje', async (_, przygotuj, wynik) => {
      przygotuj();
      const przed = localStorage.getItem('budget_offline_queue');
      expect(await zapisz(2, v(1))).toBe(wynik);
      expect(localStorage.getItem('budget_offline_queue')).toBe(przed);
    });

    it('formularz otwarty bez czekającej zmiany nie nadpisuje tej z innej karty', async () => {
      edycja(1);
      expect(await zapisz(2, null)).toBe('inna');
    });
  });

  describe('edycje samych zmienionych pól (#255)', () => {
    const T = { data: '2026-01-02', typ: 'Wydatek', kwota: 40, kategoria: 'Dom', podkategoria: '', osoba: 'Ala', komentarz: '' };
    const zLista = (zmiany, zmienione = Object.keys(zmiany)) => ({ ...T, ...zmiany, zmienione });
    const edycja = (transakcja, przed = { id: '1', ...T }) => addToQueue({ action: 'updateTransakcja', userId: 'A', payload: { id: '1', transakcja }, przed });
    const wKolejce = () => getQueuedOperations('A').map(op => op.payload.transakcja);
    const zapisz = (transakcja) => zapiszEdycje({ userId: 'A', id: '1', transakcja, podstawa: czekajacaWersja('A', '1').wersja, przed: { id: '1', ...T } });

    it('druga edycja zastępuje pierwszą i zapisuje pola obu', async () => {
      edycja(zLista({ kwota: 50 }));
      expect(await zapisz(zLista({ kwota: 50, komentarz: 'x' }, ['komentarz']))).toBe('zapisana');
      expect(wKolejce()).toEqual([zLista({ kwota: 50, komentarz: 'x' }, ['kwota', 'komentarz'])]);
    });

    it('po niewysłanym dodaniu: osobny wpis, tylko ze zmienionymi polami', async () => {
      addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { id: '1', ...T } } });
      await zapisz(zLista({ kwota: 50 }));
      expect(wKolejce()).toEqual([{ id: '1', ...T }, zLista({ kwota: 50 })]);
      expect(getQueuedOperations('A')[1].przed).toEqual({ id: '1', ...T });
    });

    it('edycja wpisu ze starszej wersji nadal zapisuje wszystkie pola', async () => {
      edycja({ ...T, kwota: 50 });
      await zapisz(zLista({ kwota: 50, komentarz: 'x' }, ['komentarz']));
      expect(wKolejce()).toEqual([{ ...T, kwota: 50, komentarz: 'x' }]);
    });

    it('zCzekajacymi: na nowszą wersję z serwera nakłada tylko zmienione pola, po kolei', () => {
      edycja(zLista({ kwota: 50 }));
      edycja(zLista({ kwota: 60, komentarz: 'x' }));
      addToQueue({ action: 'updateTransakcja', userId: 'B', payload: { id: '1', transakcja: zLista({ osoba: 'obca' }) } });
      expect(zCzekajacymi('A', { id: '1', ...T, osoba: 'Ola' })).toEqual({ id: '1', ...T, osoba: 'Ola', kwota: 60, komentarz: 'x' });
      expect(zCzekajacymi('A', { id: '2', ...T })).toEqual({ id: '2', ...T });
    });

    it('usunięcie wcześniejszej edycji: późniejsze nie pokazują już jej zmian', async () => {
      edycja(zLista({ kwota: 50 }));
      edycja(zLista({ kwota: 50, komentarz: 'x' }, ['komentarz']), { id: '1', ...T, kwota: 50 });
      skasuj('1', { przed: { id: '1', ...T, kwota: 50, komentarz: 'x' } });
      await usunZmiane(getQueuedOperations('A')[0].id, 'A');
      const [druga, usuniecie] = getQueuedOperations('A');
      expect(druga.payload.transakcja).toEqual(zLista({ komentarz: 'x' }));
      expect(druga.przed).toEqual({ id: '1', ...T });
      expect(usuniecie.przed).toEqual({ id: '1', ...T, komentarz: 'x' });
    });

    // Wierna kopia tego, co z wpisem robi wersja sprzed #255.
    describe('starsza wersja aplikacji na tej samej kolejce', () => {
      const wysylaStara = ({ payload: { transakcja: t } }) => ({
        data: t.data, typ: t.typ, kwota: Math.abs(t.kwota), kategoria: t.kategoria,
        podkategoria: t.podkategoria || null, osoba: t.osoba, komentarz: t.komentarz || null,
      });
      const edytujeStara = (kolejka, transakcja) => {
        const { blad: _b, attempts: _a, ...reszta } = kolejka.at(-1);
        return [...kolejka.slice(0, -1), { ...reszta, payload: { ...kolejka.at(-1).payload, transakcja } }];
      };

      it('wysyła pełną treść, więc niczego nie zeruje', () => {
        edycja(zLista({ kwota: 50 }));
        expect(wysylaStara(getQueuedOperations('A')[0])).toEqual({ ...T, podkategoria: null, komentarz: null, kwota: 50 });
      });

      it('jej poprawka nowego wpisu zapisze się w całości, a nie tylko w polach tamtej edycji', () => {
        edycja(zLista({ kwota: 50 }));
        localStorage.setItem('budget_offline_queue', JSON.stringify(edytujeStara(getQueuedOperations('A'), { ...T, kwota: 50, komentarz: 'x' })));
        const [transakcja] = wKolejce();
        expect(transakcja.zmienione).toBeUndefined();
        expect(zCzekajacymi('A', { id: '1', ...T })).toEqual({ id: '1', ...T, kwota: 50, komentarz: 'x' });
      });
    });
  });

  it.each(['BezTokenu', 'ZmianaKonta'])('żądanie nie wyszło (%s): zmiana zostaje bez śladu próby', async (name) => {
    dodaj('1'); dodaj('2');
    processOfflineOperation.mockRejectedValue({ message: `${name}: x`, httpStatus: 0 });
    expect(await processQueue('A')).toMatchObject({ failed: 0, ponowic: true });
    expect(processOfflineOperation).toHaveBeenCalledTimes(1);
    expect(stan()).toEqual([['1', undefined, undefined], ['2', undefined, undefined]]);
  });

  describe('usunZmiane', () => {
    const idOperacji = (i) => getQueuedOperations()[i].id;

    it('dodanie zabiera późniejsze zmiany tej transakcji, inne zostają', async () => {
      dodaj('1'); zmien('1'); zmien('2'); skasuj('1');
      expect(await usunZmiane(idOperacji(0), 'A')).toHaveLength(3);
      expect(stan().map(([id]) => id)).toEqual(['2']);
    });

    it('edycja znika sama, a następna przejmuje stan sprzed niej', async () => {
      zmien('1', { przed: { id: '1', kwota: 10 } });
      skasuj('1', { przed: { id: '1', kwota: 2 } });
      expect(await usunZmiane(idOperacji(0), 'A')).toHaveLength(1);
      expect(getQueuedOperations('A')).toEqual([expect.objectContaining({ action: 'deleteTransakcja', przed: { id: '1', kwota: 10 } })]);
    });

    it('zmiany innego użytkownika nie da się usunąć', async () => {
      dodaj('1', { userId: 'B' });
      expect(await usunZmiane(idOperacji(0), 'A')).toEqual([]);
      expect(getQueuedOperations('B')).toHaveLength(1);
    });
  });

  // ─── saveQueue QuotaExceededError ───────────────────────────────────────────

  describe('saveQueue - obsługa przepełnienia localStorage', () => {
    it('rzuca błąd gdy localStorage jest pełne', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        const err = new DOMException('QuotaExceededError');
        Object.defineProperty(err, 'name', { value: 'QuotaExceededError' });
        throw err;
      });

      expect(() =>
        addToQueue({ action: 'addTransakcja', payload: { transakcja: {} } })
      ).toThrow();
    });
  });

  describe('localStorage nie przyjmuje zapisu w trakcie wysyłki', () => {
    it('niewysłane zostają, a wysłana nie idzie drugi raz', async () => {
      dodaj('1'); dodaj('2');
      zawodzi({ 2: blad(400) });
      const przed = localStorage.getItem('budget_offline_queue');
      const pelne = () => { throw new DOMException('pełne', 'QuotaExceededError'); };
      const zapis = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(pelne);
      const kasowanie = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(pelne);
      await processQueue('A');
      expect(localStorage.getItem('budget_offline_queue')).toBe(przed);
      expect(stan()).toEqual([['2', 'dane', 1]]);
      await processQueue('A');
      expect(wyslane()).toEqual(['add 1', 'add 2']);
      zapis.mockRestore();
      kasowanie.mockRestore();

      // Pierwszy udany zapis przenosi to na dysk.
      dodaj('3');
      expect(JSON.parse(localStorage.getItem('budget_offline_queue')).map(nr)).toEqual(['2', '3']);
      expect(stan()[0]).toEqual(['2', 'dane', 1]);
    });
  });

  // ─── Kolejka per użytkownik (współdzielone urządzenie) ───────────────────────

  describe('operacje innego użytkownika', () => {
    const tx = { data: '2026-01-01', kwota: 10 };

    it('getQueuedOperations(userId) zwraca tylko operacje tego użytkownika i stare wpisy bez userId', () => {
      addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: tx } });
      addToQueue({ action: 'addTransakcja', userId: 'B', payload: { transakcja: tx } });
      addToQueue({ action: 'addTransakcja', payload: { transakcja: tx } });
      expect(getQueuedOperations('A')).toHaveLength(2);
      expect(getQueuedOperations('B')).toHaveLength(2);
      expect(getQueuedOperations()).toHaveLength(3);
    });

    it('processQueue(userId) nie wysyła operacji innego konta i zostawia je w kolejce', async () => {
      processOfflineOperation.mockResolvedValue({ success: true });
      addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: tx } });
      addToQueue({ action: 'addTransakcja', userId: 'B', payload: { transakcja: tx } });

      const result = await processQueue('B');

      expect(result.succeeded).toBe(1);
      expect(processOfflineOperation).toHaveBeenCalledTimes(1);
      expect(processOfflineOperation.mock.calls[0][0].userId).toBe('B');
      const left = getQueuedOperations();
      expect(left).toHaveLength(1);
      expect(left[0].userId).toBe('A');
      expect(left[0].attempts).toBeUndefined();
    });

    it('wylogowanie w trakcie wysyłki: reszta nie jest wysyłana ani przywracana do kolejki (#200)', async () => {
      const dodaj = (userId) => addToQueue({ action: 'deleteTransakcja', userId, payload: { id: userId } });
      dodaj('A'); dodaj('A'); dodaj('B');
      let wylogowany = false;
      processOfflineOperation.mockImplementation(async () => {
        usunOperacjeUzytkownika('A');
        wylogowany = true;
        throw new Error('sesja zniknęła');
      });
      await processQueue('A', { przerwij: () => wylogowany });
      expect(processOfflineOperation).toHaveBeenCalledTimes(1);
      expect(getQueuedOperations().map(op => op.userId)).toEqual(['B']);
    });

    it('przerwana bez wylogowania zostawia niewysłane operacje', async () => {
      const dodaj = (id) => addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: { id } });
      dodaj('1'); dodaj('2');
      let stop = false;
      processOfflineOperation.mockImplementation(async () => { stop = true; });
      await processQueue('A', { przerwij: () => stop });
      expect(getQueuedOperations('A').map(op => op.payload.id)).toEqual(['2']);
    });

    it('nie gubi operacji dodanych w trakcie synchronizacji', async () => {
      addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: tx } });
      processOfflineOperation.mockImplementation(async () => {
        // połączenie znów zerwane — użytkownik dodaje kolejną transakcję offline
        addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: { id: 'x' } });
        return { success: true };
      });

      await processQueue('A');

      const left = getQueuedOperations('A');
      expect(left).toHaveLength(1);
      expect(left[0].action).toBe('deleteTransakcja');
    });
  });
});
