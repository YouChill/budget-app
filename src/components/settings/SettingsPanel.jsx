import { useState } from 'react';
import ConfirmDialog from '../ConfirmDialog';
import { Icons } from '../Icons';
import CategoriesTab from './CategoriesTab';
import PeopleTab from './PeopleTab';

// ============================================
// USTAWIENIA - Zarządzanie słownikami
// ============================================
// Powłoka: zakładki, komunikaty sukcesu/błędu, wspólna blokada przycisków
// w trakcie zapisu i dialog potwierdzenia. Logika słowników w zakładkach.
export default function SettingsPanel({ kategorie, osoby, transakcje, onKategorieChange, onOsobyChange }) {
  const [activeTab, setActiveTab] = useState('kategorie');
  const [isProcessing, setIsProcessing] = useState(false);
  const [settingsError, setSettingsError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  // Dialog potwierdzenia
  const [confirmDialog, setConfirmDialog] = useState(null);

  const showSuccess = (msg) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 3000);
  };

  const showError = (msg) => {
    setSettingsError(msg);
    setTimeout(() => setSettingsError(null), 5000);
  };

  const tabProps = { transakcje, isProcessing, setIsProcessing, showError, showSuccess, confirm: setConfirmDialog };

  return (
    <>
      <div className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm p-4 sm:p-6">
        {/* Tabs */}
        <div className="flex gap-1">
          <button
            onClick={() => setActiveTab('kategorie')}
            className={`flex items-center gap-2 min-h-11 px-4 py-2.5 rounded-xl text-sm font-medium transition-all ${
              activeTab === 'kategorie'
                ? 'bg-indigo-100 text-indigo-700'
                : 'text-gray-500 hover:bg-gray-100'
            }`}
          >
            <Icons.Tag />
            Kategorie
          </button>
          <button
            onClick={() => setActiveTab('osoby')}
            className={`flex items-center gap-2 min-h-11 px-4 py-2.5 rounded-xl text-sm font-medium transition-all ${
              activeTab === 'osoby'
                ? 'bg-indigo-100 text-indigo-700'
                : 'text-gray-500 hover:bg-gray-100'
            }`}
          >
            <Icons.User />
            Osoby
          </button>
        </div>

        {/* Komunikaty */}
        <div className="pt-3">
          {settingsError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700 mb-2">
              {settingsError}
            </div>
          )}
          {successMsg && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-700 mb-2">
              {successMsg}
            </div>
          )}
        </div>

        {/* Content */}
        <div className="pt-2">
          {/* Obie zakładki zamontowane — przełączanie nie gubi wpisanego tekstu
              ani rozwiniętych kategorii. */}
          <div hidden={activeTab !== 'kategorie'}>
            <CategoriesTab kategorie={kategorie} onKategorieChange={onKategorieChange} {...tabProps} />
          </div>
          <div hidden={activeTab !== 'osoby'}>
            <PeopleTab osoby={osoby} onOsobyChange={onOsobyChange} {...tabProps} />
          </div>
        </div>
      </div>

      {/* Dialog potwierdzenia — zamykany przed wykonaniem akcji */}
      {confirmDialog && (
        <ConfirmDialog
          title={confirmDialog.title}
          message={confirmDialog.message}
          isWarning={confirmDialog.isWarning}
          onConfirm={() => {
            const { onConfirm } = confirmDialog;
            setConfirmDialog(null);
            onConfirm();
          }}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
    </>
  );
}
