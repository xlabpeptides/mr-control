'use client';
import React, { useState, useEffect } from 'react';
import { auth, db } from '../../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc, collection, getDocs } from 'firebase/firestore';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line } from 'recharts';
import Header from '../../components/Header';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

const COLORS = { blue: '#3b82f6', orange: '#f97316', indigo: '#6366f1' };

export interface Signal {
  id: string;
  customer: string | any;
  store: string | any;
  driver: string | any;
  placedAt: string | any;
  pickedUpAt: string | any;
  deliveredAt: string | any;
  delay: number | any;
  createdAt: string | any;
  platform?: string | any;
  paymentMethod?: string | any;
  glovoOrderId?: string | number | null | any;
  orderValue?: number | string | any;
  clientPhone?: string | any;
  driverPhone?: string | any;
  distance?: string | number | any;
}

export default function AnalysisPage() {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userDepartments, setUserDepartments] = useState<string[]>([]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const userRef = doc(db, "users", user.uid);
          const userSnap = await getDoc(userRef);
          if (userSnap.exists()) {
            const userData = userSnap.data();
            setUserRole(userData.role || null);
            setUserDepartments(userData.departments || []);
          } 
        } catch (error) {
          console.error("Error fetching user data: ", error);
        }
      } else {
        window.location.href = "/login";
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const fetchSignals = async () => {
      try {
        const signalsCollection = collection(db, 'signals');
        const signalsSnapshot = await getDocs(signalsCollection);
        const signalsList = signalsSnapshot.docs.map(doc => doc.data() as Signal);
        setSignals(signalsList);
      } catch (error) {
        console.error("Error fetching signals: ", error);
      }
      setLoading(false);
    };
    if(userRole) fetchSignals(); // Fetch signals only after user role is determined
  }, [userRole]);

  // Data Aggregation
  const signalsByStore = signals.reduce((acc, signal) => {
    acc[signal.store] = (acc[signal.store] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  const chartDataByStore = Object.keys(signalsByStore).map(store => ({ name: store, 'Брой сигнали': signalsByStore[store] })).sort((a, b) => b['Брой сигнали'] - a['Брой сигнали']);

  const signalsByDriver = signals.reduce((acc, signal) => {
    if (signal.driver && signal.driver.trim() !== 'Липсва шофьор' && signal.driver.trim() !== '') {
        acc[signal.driver] = (acc[signal.driver] || 0) + 1;
    }
    return acc;
  }, {} as Record<string, number>);
  const chartDataByDriver = Object.keys(signalsByDriver).map(driver => ({ name: driver, value: signalsByDriver[driver] })).sort((a, b) => a.value - b.value);

  const signalsByDay = signals.reduce((acc, signal) => {
    const date = new Date(signal.placedAt).toLocaleDateString('bg-BG');
    acc[date] = (acc[date] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  
  const last7Days = [...Array(7)].map((_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return d.toLocaleDateString('bg-BG');
  }).reverse();

  const chartDataByDay = last7Days.map(date => ({
    name: date,
    'Брой сигнали': signalsByDay[date] || 0,
  }));

  // Summary Data
  const totalSignals = signals.length;
  const averageDelay = totalSignals > 0 ? Math.round(signals.reduce((acc, s) => acc + s.delay, 0) / totalSignals) : 0;
  const mostProblematicStore = chartDataByStore.length > 0 ? chartDataByStore[0].name : 'N/A';

  if (loading) {
    return <div className="w-full h-screen flex items-center justify-center"><p>Loading...</p></div>;
  }

  return (
    <div className="min-h-screen bg-gray-100 bg-[url('/bg-1.jpg')] bg-cover bg-center">
      <Header activeModule={null} setActiveModule={() => {}} userRole={userRole} userDepartments={userDepartments} />
      <main className="p-4 sm:p-6 md:p-10">
        <Link href="/" className="flex items-center gap-2 px-6 py-2 bg-white/50 backdrop-blur-md border border-white/60 rounded-full text-slate-800 font-bold hover:bg-white/80 transition-all mb-6 w-fit shadow-sm">
          <ArrowLeft size={20} /> Назад към Таблото
        </Link>

        {/* Summary Section */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-10">
            <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl">
                <h3 className="text-slate-600 text-lg font-semibold">Общо сигнали</h3>
                <p className="text-5xl font-extrabold text-blue-600">{totalSignals}</p>
            </div>
            <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl">
                <h3 className="text-slate-600 text-lg font-semibold">Средно закъснение (мин)</h3>
                <p className="text-5xl font-extrabold text-blue-600">{averageDelay}</p>
            </div>
            <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl">
                <h3 className="text-slate-600 text-lg font-semibold">Най-проблемен обект</h3>
                <p className="text-3xl font-extrabold text-blue-600">{mostProblematicStore}</p>
            </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Bar Chart - Signals by Store */}
          <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl">
            <h3 className="text-xl font-bold text-slate-800 mb-4">Сигнали по обекти</h3>
            <ResponsiveContainer width="100%" height={300}>
                <BarChart data={chartDataByStore} margin={{ top: 5, right: 20, left: -10, bottom: 5 }}>
                    <defs>
                        <linearGradient id="colorUv" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={COLORS.blue} stopOpacity={0.8}/>
                        <stop offset="95%" stopColor={COLORS.blue} stopOpacity={0.2}/>
                        </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(0, 0, 0, 0.05)" />
                    <XAxis dataKey="name" stroke="#334155" tick={{ fill: '#475569' }}/>
                    <YAxis stroke="#334155" tick={{ fill: '#475569' }}/>
                    <Tooltip contentStyle={{ backgroundColor: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '1rem' }} />
                    <Bar dataKey="Брой сигнали" fill="url(#colorUv)" radius={[10, 10, 0, 0]} />
                </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Horizontal Bar Chart - Signals by Driver */}
        <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl w-full overflow-x-auto overflow-y-hidden pb-4">
            <h3 className="text-xl font-bold text-slate-800 mb-4">Графика с шофьори</h3>
            <div className="min-w-[700px]">
                 <ResponsiveContainer width="100%" height={300}>
                    <BarChart layout="vertical" data={chartDataByDriver} margin={{ top: 5, right: 30, left: 150, bottom: 5 }}>
                        <defs>
                            <linearGradient id="colorIndigo" x1="0" y1="0" x2="1" y2="0">
                                <stop offset="5%" stopColor={COLORS.indigo} stopOpacity={0.8}/>
                                <stop offset="95%" stopColor={COLORS.blue} stopOpacity={0.6}/>
                            </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(0, 0, 0, 0.05)" />
                        <XAxis type="number" stroke="#334155" tick={{ fill: '#475569' }} />
                        <YAxis dataKey="name" type="category" stroke="#334155" tick={{ fill: '#475569' }} />
                        <Tooltip contentStyle={{ backgroundColor: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '1rem' }} />
                        <Bar dataKey="value" name="Брой сигнали" fill="url(#colorIndigo)" radius={[0, 10, 10, 0]} />
                    </BarChart>
                </ResponsiveContainer>
            </div>
          </div>

          {/* Line Chart - Trend by Day */}
          <div className="bg-white/40 backdrop-blur-2xl border border-white/60 rounded-[2.5rem] p-8 shadow-xl lg:col-span-2">
            <h3 className="text-xl font-bold text-slate-800 mb-4">Тенденция по дни (последните 7 дни)</h3>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={chartDataByDay} margin={{ top: 5, right: 20, left: -10, bottom: 5 }}>
                <defs>
                    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
                        <feGaussianBlur in="SourceAlpha" stdDeviation="3" result="blur"/>
                        <feOffset in="blur" dx="0" dy="4" result="offsetBlur"/>
                        <feMerge>
                            <feMergeNode in="offsetBlur"/>
                            <feMergeNode in="SourceGraphic"/>
                        </feMerge>
                    </filter>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(0, 0, 0, 0.05)" />
                <XAxis dataKey="name" stroke="#334155" tick={{ fill: '#475569' }}/>
                <YAxis stroke="#334155" tick={{ fill: '#475569' }}/>
                <Tooltip contentStyle={{ backgroundColor: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '1rem' }} />
                <Line type="monotone" dataKey="Брой сигнали" stroke={COLORS.orange} strokeWidth={4} filter="url(#shadow)"/>
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </main>
    </div>
  );
}