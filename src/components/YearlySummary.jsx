import { useState } from 'react';
import { useOffline } from '../hooks/useOffline';
import { useYearlyData } from '../hooks/useYearlyData';
import { brakPolaczenia, radaOLogowaniu } from '../lib/bladPobrania';
import { sprawdzOdswiezanie } from '../lib/odswiezanieTokenu';
import { NieWczytano, Nieaktualne, Ostrzezenie } from './BladPobrania';
import { LoaderIcon } from './yearly/primitives';
import OverviewTab from './yearly/OverviewTab';
import CompareTab from './yearly/CompareTab';
import PersonsTab from './yearly/PersonsTab';

const TABS = [
  { id: 'overview', label: 'Przegląd' },
  { id: 'compare', label: 'Porównanie lat' },
  { id: 'persons', label: 'Osoby' },
];

export default function YearlySummary({ year, zmiany }) {
  const [activeTab, setActiveTab] = useState('overview');
  const data = useYearlyData(year, zmiany);
  const { isOffline } = useOffline();
  // Bez sieci ponowienie nic nie da. Gdy brakuje tylko tokenu, prosi o niego od
  // razu, a dane pobiorą się same, gdy przyjdzie.
  const onPonow = !isOffline ? data.odswiez : navigator.onLine ? sprawdzOdswiezanie : undefined;

  if (data.isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="flex items-center gap-3 text-gray-500">
          <LoaderIcon />
          <span>Ładowanie danych rocznych...</span>
        </div>
      </div>
    );
  }

  if (!data.wczytany) {
    return <NieWczytano czego="tego roku" powod={isOffline ? brakPolaczenia() : radaOLogowaniu(data.przyczyna)} onPonow={onPonow} />;
  }

  return (
    <div className="space-y-6">
      {/* Bez sieci jedno zdanie, także o tym, czego brakuje. */}
      {isOffline && (
        <Nieaktualne
          isOffline
          onPonow={onPonow}
          braki={activeTab === 'overview' && data.bladPoprzedniego && !data.wczytanyPoprzedni ? `, brakuje porównania z rokiem ${year - 1}`
            : activeTab === 'compare' && data.bladLat && !data.wczytaneLata ? ', brakuje listy lat do porównania' : null}
        />
      )}
      {!isOffline && data.blad && <Nieaktualne onPonow={onPonow} />}
      {!isOffline && data.bladPoprzedniego && activeTab === 'overview' && (
        <Ostrzezenie onPonow={onPonow}>
          {data.wczytanyPoprzedni
            ? `Nie udało się odświeżyć roku ${year - 1} — porównanie z nim może być nieaktualne.`
            : `Nie udało się wczytać roku ${year - 1} — brak porównania z poprzednim rokiem.`}
        </Ostrzezenie>
      )}
      {!isOffline && data.bladLat && activeTab === 'compare' && (
        <Ostrzezenie onPonow={onPonow}>Nie udało się pobrać listy lat do porównania.</Ostrzezenie>
      )}
      <div className="flex gap-1 bg-white rounded-2xl shadow-sm border border-gray-100 p-1 overflow-x-auto">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-medium transition-all whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-indigo-500 text-white shadow-sm'
                : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'overview' && (
        <OverviewTab
          prevYearData={data.prevYearData}
          monthlyData={data.monthlyData}
          totalIncome={data.totalIncome}
          totalExpenses={data.totalExpenses}
          totalBalance={data.totalBalance}
          avgMonthlyExpense={data.avgMonthlyExpense}
          cumulativeSavings={data.cumulativeSavings}
          categoryData={data.categoryData}
          maxCategoryValue={data.maxCategoryValue}
          yoyIncome={data.yoyIncome}
          yoyExpenses={data.yoyExpenses}
          yoyBalance={data.yoyBalance}
        />
      )}

      {activeTab === 'compare' && (
        <CompareTab
          year={year}
          availableYears={data.availableYears}
          compareYear={data.compareYear}
          setCompareYear={data.setCompareYear}
          isLoadingCompare={data.isLoadingCompare}
          bladPorownania={!isOffline && data.bladPorownania}
          wczytanePorownanie={data.wczytanePorownanie}
          onPonow={onPonow}
          totalIncome={data.totalIncome}
          totalExpenses={data.totalExpenses}
          compareTotalIncome={data.compareTotalIncome}
          compareTotalExpenses={data.compareTotalExpenses}
          compareChartData={data.compareChartData}
          categoryCompareTable={data.categoryCompareTable}
        />
      )}

      {activeTab === 'persons' && (
        <PersonsTab
          personData={data.personData}
          personPieData={data.personPieData}
        />
      )}
    </div>
  );
}
