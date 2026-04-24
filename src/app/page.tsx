'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { auth, db } from '@/lib/firebase';
import { doc, getDoc, setDoc, collection, getDocs, query } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import Header from '@/components/Header';
import PizzaLoader from '@/components/PizzaLoader';
import DeliveriesModule from '@/components/DeliveriesModule';
import DeliveryAnalytics from '@/components/DeliveryAnalytics';
import NewAuditModule from '@/components/NewAuditModule';
import AuditHistory from '@/components/AuditHistory';
import DeepAnalytics from '@/components/DeepAnalytics';
import AccountingModule from '@/components/AccountingModule';
import { Truck, Book, FileClock, AreaChart, Lock, FilePlus, LayoutDashboard, Briefcase } from 'lucide-react';
import { Signal } from '@/lib/types';

const portalModuleConfig: any = {
  Контролинг: { name: 'Контролинг', icon: <Briefcase className="w-12 h-12 mx-auto mb-4 text-white" /> },
  Доставки: { name: 'Доставки', icon: <Truck className="w-12 h-12 mx-auto mb-4 text-white" /> },
  Счетоводство: { name: 'Счетоводство', icon: <Book className="w-12 h-12 mx-auto mb-4 text-white" /> },
};

const subTabConfig: any = {
    Контролинг: {
        default: 'auditHistory',
        tabs: {
            newAudit: { name: 'Нова проверка', icon: <FilePlus size={16} /> },
            auditHistory: { name: 'История', icon: <FileClock size={16} /> },
            deepAnalytics: { name: 'Анализ', icon: <AreaChart size={16} /> },
        }
    },
    Доставки: {
        default: 'dashboard',
        tabs: {
            dashboard: { name: 'Табло', icon: <LayoutDashboard size={16} /> },
            analysis: { name: 'Анализ', icon: <AreaChart size={16} /> },
        }
    }
};

const SubNav = ({ module, activeTab, setActiveTab } : any) => {
    const config = subTabConfig[module];
    if (!config) return null;

    return (
        <div className="flex justify-center mb-8">
            <div className="flex items-center gap-2 p-1.5 bg-white/40 backdrop-blur-xl border border-white/50 rounded-2xl shadow-lg">
                {Object.entries(config.tabs).map(([key, value] : any) => (
                    <button 
                        key={key} 
                        onClick={() => setActiveTab(key)}
                        className={`flex items-center gap-2.5 px-6 py-2.5 rounded-xl text-sm font-bold transition-all duration-300 ${activeTab === key ? 'bg-white shadow-md text-slate-800' : 'text-slate-600 hover:text-slate-900'}`}>
                        {value.icon}
                        <span>{value.name}</span>
                    </button>
                ))}
            </div>
        </div>
    )
}

export default function Dashboard() {
  // User and Auth State
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userDepartments, setUserDepartments] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  // Two-Tier Navigation State
  const [activeModule, setActiveModule] = useState<string | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<string | null>(null);

  // Deliveries Data State (Persists across sub-tabs)
  const [isProcessing, setIsProcessing] = useState(false);
  const [allSignals, setAllSignals] = useState<Signal[]>([]);
  const [lateOrders, setLateOrders] = useState<Signal[]>([]);
  const [stats, setStats] = useState({ totalOrders: 0, lateOrdersCount: 0, latePercentage: '0.00', avgPreparationTime: '0.00' });

  // Set the sub-tab when the main module changes
  useEffect(() => {
    if (activeModule && subTabConfig[activeModule]) {
        setActiveSubTab(subTabConfig[activeModule].default);
    } else {
        setActiveSubTab(null); // No sub-tabs for this module
    }
  }, [activeModule]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setLoading(true);
      if (user) {
        const userRef = doc(db, 'users', user.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          const userData = userSnap.data();
           if (userData.status === 'pending' || userData.status === 'inactive') {
            alert('Акаунтът ви не е активен или очаква одобрение.');
            await auth.signOut();
            window.location.href = '/login';
            return;
          }
          setUserRole(userData.role);
          const departments = Array.isArray(userData.departments) ? userData.departments : [];
          setUserDepartments(departments);
          
          if (userData.role !== 'Администратор' && departments.length > 0) {
              setActiveModule(departments[0]); // Auto-select first available module
          }

        } else { await auth.signOut(); window.location.href = '/login'; }
      } else { window.location.href = '/login'; }
      setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (activeModule === 'Доставки') fetchSignals();
  }, [activeModule]);

  useEffect(() => {
    if (allSignals.length > 0) {
        const lateSignals = allSignals.filter(s => s.delay && s.delay >= 65);
        const validPrepTimes = allSignals.map(s => s.prepDuration).filter(d => typeof d === 'number' && !isNaN(d));
        const avgPrepTime = validPrepTimes.length > 0 ? (validPrepTimes.reduce((a, b) => a + (b as number), 0) / validPrepTimes.length) : 0;
        setLateOrders(lateSignals);
        setStats({
            totalOrders: allSignals.length,
            lateOrdersCount: lateSignals.length,
            latePercentage: (allSignals.length > 0 ? (lateSignals.length / allSignals.length) * 100 : 0).toFixed(2),
            avgPreparationTime: avgPrepTime.toFixed(2),
        });
    }
  }, [allSignals]);

  const fetchSignals = async () => {
    setIsProcessing(true);
    try {
      const q = query(collection(db, "signals"));
      const querySnapshot = await getDocs(q);
      const data = querySnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })) as Signal[];
      setAllSignals(data.sort((a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime()));
    } finally { setIsProcessing(false); }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    // ... existing file upload logic ...
  };

  const handleKitchenUpload = (e: any) => {
     // ... existing kitchen upload logic ...
  };

  const renderAdminPortal = () => {
    const availableModules = userRole === 'Администратор' ? Object.keys(portalModuleConfig) : (userDepartments || []);
    return (
        <div className="text-center px-4 pt-24">
            <h1 className="text-4xl md:text-5xl font-bold text-slate-800 mb-4">{userRole === 'Администратор' ? "Административен Портал" : "Портал на служителя"}</h1>
            <p className="text-slate-600 mb-12 text-lg">Моля, изберете модул за работа.</p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 max-w-5xl mx-auto">
                {Object.keys(portalModuleConfig).map(moduleKey => {
                    const module = portalModuleConfig[moduleKey];
                    const isAvailable = availableModules.includes(moduleKey);
                    return (
                        <div key={moduleKey} 
                             onClick={() => isAvailable && setActiveModule(moduleKey)}
                             className={`p-8 rounded-3xl shadow-2xl transition-all duration-300 ${isAvailable ? 'bg-gradient-to-br from-blue-500 to-indigo-600 cursor-pointer transform hover:scale-105 hover:shadow-indigo-400/50' : 'bg-slate-400/50 cursor-not-allowed'}`}>
                            {isAvailable ? module.icon : <Lock className="w-12 h-12 mx-auto mb-4 text-slate-600"/>}
                            <h2 className={`text-2xl font-bold ${isAvailable ? 'text-white' : 'text-slate-600'}`}>{module.name}</h2>
                        </div>
                    )
                })}
            </div>
        </div>
    )
  };

  const renderModuleContent = () => {
    if (!activeModule || !activeSubTab) return null;
    
    if (activeModule === 'Доставки') {
        if (activeSubTab === 'dashboard') {
            return <DeliveriesModule signals={allSignals} isProcessing={isProcessing} onFileUpload={handleFileUpload} onKitchenUpload={handleKitchenUpload} fetchSignals={fetchSignals} />;
        }
        if (activeSubTab === 'analysis') {
            return <DeliveryAnalytics orders={allSignals} lateOrders={lateOrders} stats={stats} />
        }
    }

    if (activeModule === 'Контролинг') {
        if (activeSubTab === 'newAudit') {
            return <NewAuditModule />;
        }
        if (activeSubTab === 'auditHistory') {
            // Pass setActiveModule and setActiveSubTab for navigation (e.g. from history to new audit)
            return <AuditHistory setActiveModule={(mod: string) => { setActiveModule(mod); setActiveSubTab('newAudit'); }} />;
        }
        if (activeSubTab === 'deepAnalytics') {
            return <DeepAnalytics />;
        }
    }

    if (activeModule === 'Счетоводство') {
         return <AccountingModule />;
    }

    return null;
  };
  
  if (loading) return <div className="min-h-screen w-full flex items-center justify-center"><PizzaLoader /></div>;

  return (
    <div className="min-h-screen w-full">
      <Header 
        activeModule={activeModule} 
        setActiveModule={setActiveModule}
        userRole={userRole}
        userDepartments={userDepartments}
      />
      <main className="px-4">
        {activeModule === null ? (
            renderAdminPortal() 
        ) : (
            <div className="pt-28">
                <SubNav module={activeModule} activeTab={activeSubTab} setActiveTab={setActiveSubTab} />
                {renderModuleContent()}
            </div>
        )}
      </main>
    </div>
  );
}
