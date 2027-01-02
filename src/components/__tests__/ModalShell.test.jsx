import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import ModalShell from '../ModalShell';
import ConfirmDialog from '../ConfirmDialog';
import { poZamknieciuModali } from '../../lib/historiaModali';

let onClose;

beforeEach(() => {
  onClose = vi.fn();
});

// popstate po sprzątaniu: następny test ma zacząć od spokojnej historii.
const spokoj = () => new Promise(r => setTimeout(r, 20));
afterEach(async () => {
  cleanup();
  await spokoj();
});

describe('ModalShell', () => {
  it('renderuje dialog z semantyką ARIA', () => {
    render(
      <ModalShell onClose={onClose} ariaLabel="Testowy dialog">
        <button>OK</button>
      </ModalShell>
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-label', 'Testowy dialog');
  });

  it('przenosi focus do pierwszego elementu w modalu', () => {
    render(
      <ModalShell onClose={onClose} ariaLabel="Dialog">
        <button>Pierwszy</button>
        <button>Drugi</button>
      </ModalShell>
    );
    expect(document.activeElement).toBe(screen.getByText('Pierwszy'));
  });

  it('zamyka modal klawiszem Escape', () => {
    render(
      <ModalShell onClose={onClose} ariaLabel="Dialog">
        <button>OK</button>
      </ModalShell>
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('zamyka modal kliknięciem w tło (ale nie w panel)', () => {
    render(
      <ModalShell onClose={onClose} ariaLabel="Dialog">
        <button>OK</button>
      </ModalShell>
    );
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('zamyka modal na popstate (przycisk wstecz)', async () => {
    render(
      <ModalShell onClose={onClose} ariaLabel="Dialog">
        <button>OK</button>
      </ModalShell>
    );
    window.history.back();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('na popstate zamyka tylko modal na szczycie stosu', async () => {
    const onCloseBottom = vi.fn();
    const onCloseTop = vi.fn();
    render(
      <>
        <ModalShell onClose={onCloseBottom} ariaLabel="Dolny">
          <button>A</button>
        </ModalShell>
        <ModalShell onClose={onCloseTop} ariaLabel="Górny">
          <button>B</button>
        </ModalShell>
      </>
    );
    window.history.back();
    await waitFor(() => expect(onCloseTop).toHaveBeenCalledTimes(1));
    expect(onCloseBottom).not.toHaveBeenCalled();
  });

  // StrictMode w trybie deweloperskim montuje efekty dwa razy (#224).
  it('StrictMode: okno zostaje otwarte, a „wstecz" zamyka je za pierwszym razem', async () => {
    window.history.replaceState({ idx: 7 }, '');
    render(
      <StrictMode>
        <ModalShell onClose={onClose} ariaLabel="Dialog"><button>OK</button></ModalShell>
      </StrictMode>
    );
    await spokoj();
    expect(onClose).not.toHaveBeenCalled();
    expect(window.history.state).toMatchObject({ modal: true, idx: 8 });
    window.history.back();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(window.history.state).toEqual({ idx: 7 });
  });
});

describe('ModalShell — zmiana widoku z wnętrza modala', () => {
  it('poZamknieciuModali czeka, aż wpis modala zniknie z historii', async () => {
    window.history.replaceState({ idx: 3 }, '', '/strona');
    const { unmount } = render(
      <ModalShell onClose={onClose} ariaLabel="Menu"><button>OK</button></ModalShell>
    );
    expect(window.history.state).toMatchObject({ modal: true, idx: 4 });

    const stanPrzyPrzejsciu = vi.fn();
    poZamknieciuModali(() => stanPrzyPrzejsciu(window.history.state));
    expect(stanPrzyPrzejsciu).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(stanPrzyPrzejsciu).toHaveBeenCalledWith({ idx: 3 }));
  });

  it('historia={false}: modal nie dotyka historii', () => {
    window.history.replaceState({ idx: 0 }, '');
    const { unmount } = render(
      <ModalShell onClose={onClose} ariaLabel="Strażnik" historia={false}><button>OK</button></ModalShell>
    );
    expect(window.history.state).toEqual({ idx: 0 });
    unmount();
    expect(window.history.state).toEqual({ idx: 0 });
  });
});

describe('ConfirmDialog', () => {
  it('renderuje tytuł, treść i wywołuje callbacki', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        title="Usunąć element?"
        message="Tej operacji nie można cofnąć."
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    expect(screen.getByText('Usunąć element?')).toBeInTheDocument();
    expect(screen.getByText('Tej operacji nie można cofnąć.')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Anuluj'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Usuń'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('obsługuje własne etykiety i wariant ostrzegawczy', () => {
    render(
      <ConfirmDialog
        title="Nadpisanie budżetu"
        message="Istnieje budżet roczny."
        confirmLabel="Nadpisz"
        cancelLabel="Wróć"
        isWarning
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText('Nadpisz')).toBeInTheDocument();
    expect(screen.getByText('Wróć')).toBeInTheDocument();
  });

  // Bez act(), które dokańcza efekty przed powrotem do testu i ukrywa odstęp.
  it('wpis historii jest gotowy, zanim okno pojawi się na ekranie', async () => {
    window.history.replaceState(null, '');
    const act = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    try {
      const wpisPrzyPokazaniu = new Promise(ok => {
        new MutationObserver((_, o) => { o.disconnect(); ok(window.history.state?.modal); }).observe(div, { childList: true });
      });
      root.render(<ModalShell onClose={onClose} ariaLabel="Dialog"><button>OK</button></ModalShell>);
      expect(await wpisPrzyPokazaniu).toBe(true);
    } finally {
      root.unmount();
      div.remove();
      await spokoj();
      globalThis.IS_REACT_ACT_ENVIRONMENT = act;
    }
  });

  it('poZamknieciuModali: bezpiecznik poprzedniej akcji nie wymusza następnej', async () => {
    window.history.replaceState(null, '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pierwsza = vi.fn();
      const druga = vi.fn();
      poZamknieciuModali(pierwsza);
      vi.advanceTimersByTime(400);
      expect(pierwsza).toHaveBeenCalledTimes(1);

      window.history.replaceState({ modal: true }, ''); // menu jeszcze się cofa
      poZamknieciuModali(druga);
      vi.advanceTimersByTime(450); // 850 ms od pierwszej, 450 od drugiej
      expect(druga).not.toHaveBeenCalled();
      vi.advanceTimersByTime(50); // jej własny bezpiecznik
      expect(druga).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      window.history.replaceState(null, '');
    }
  });
});
