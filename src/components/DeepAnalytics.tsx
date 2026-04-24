'use client';

import React, { useState, useEffect } from 'react';
import { db } from '@/lib/firebase';
import { collection, getDocs, query } from 'firebase/firestore';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { Loader2, TrendingUp, Users, AlertCircle, Award, Calendar, Store } from 'lucide-react';

interface AuditData {
  id: string;
  store: string;
  score: number;
  deviations?: any;
}

const StatCard = ({ title, value, icon, colorClass, unit = '' }: { title: string, value: string | number, icon: React.ReactNode, colorClass: string, unit?: string }) => (
  <div className="bg-white/30 backdrop-blur-lg p-6 rounded-2xl flex items-center gap-5 border border-white/40 shadow-md">
    <div className={`p-4 rounded-full ${colorClass}`}>{icon}</div>
    <div>
      <p className="text-slate-500 text-sm font-semibold uppercase tracking-wider">{title}</p>
      <p className="text-3xl font-bold text-slate-800">{value}{unit}</p>
    </div>
  </div>
);

const ProgressBar = ({ label, value, max, colorClass }: { label: string, value: number, max: number, colorClass: string }) => (
    <div>
        <div className="flex justify-between items-center mb-1">
            <span className="text-sm font-medium text-slate-700">{label}</span>
            <span className="text-sm font-bold text-slate-800">{value}</span>
        </div>
        <div className="w-full bg-white/40 rounded-full h-2.5">
            <div className={`${colorClass} h-2.5 rounded-full`} style={{ width: `${(value / max) * 100}%` }}></div>
        </div>
    </div>
);

const DeepAnalytics = () => {
  const [audits, setAudits] = useState<AuditData[]>([]);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<{ avgScore: number, totalAudits: number, topDeviation: string, topStore: string }>({ avgScore: 0, totalAudits: 0, topDeviation: 'N/A', topStore: 'N/A' });
  const [filters, setFilters] = useState({ store: '', startDate: '', endDate: '' });
  const [storeList, setStoreList] = useState<string[]>([]);

  useEffect(() => {
    const fetchAudits = async () => {
      setLoading(true);
      try {
        let auditsQuery = collection(db, 'controlling_audits');
        const querySnapshot = await getDocs(auditsQuery);
        const auditsData: AuditData[] = querySnapshot.docs.map(doc => {
            const data = doc.data() as AuditData;
            return {
                id: doc.id,
                store: data.store,
                score: data.score,
                deviations: data.deviations
            };
        });
        setAudits(auditsData);

        if (auditsData.length > 0) {
          const totalScore = auditsData.reduce((acc, audit) => acc + audit.score, 0);
          const avgScore = totalScore / auditsData.length;
          
          const allDeviations = auditsData.flatMap(audit => Object.values(audit.deviations || {}).flat().filter((d: any) => d.penalty > 0));
          const deviationCounts = allDeviations.reduce((acc: { [key: string]: number }, dev: any) => {
              acc[dev.category] = (acc[dev.category] || 0) + 1;
              return acc;
          }, {});
          const topDeviation = Object.keys(deviationCounts).sort((a,b) => deviationCounts[b] - deviationCounts[a])[0] || 'Няма';

          const storeScores = auditsData.reduce((acc: { [key: string]: { total: number, count: number } }, { store, score }) => {
              if (!acc[store]) acc[store] = { total: 0, count: 0 };
              acc[store].total += score;
              acc[store].count += 1;
              return acc;
          }, {});
          const topStore = Object.keys(storeScores).sort((a, b) => (storeScores[b].total / storeScores[b].count) - (storeScores[a].total / storeScores[a].count))[0] || 'Няма';
          
          setStats({ avgScore: Math.round(avgScore), totalAudits: auditsData.length, topDeviation, topStore });
          setStoreList(Object.keys(storeScores));
        }

      } catch (error) {
        console.error("Error fetching audits: ", error);
      }
      setLoading(false);
    };

    fetchAudits();
  }, [filters]);

    const chartData = storeList.map(store => {
        const storeAudits = audits.filter(a => a.store === store);
        const avg = storeAudits.reduce((acc, a) => acc + a.score, 0) / storeAudits.length;
        return { name: store, Среден_Резултат: Math.round(avg) };
    }).sort((a, b) => b.Среден_Резултат - a.Среден_Резултат);

    const allDeviations = audits.flatMap(audit => Object.values(audit.deviations || {}).flat().filter((d: any) => d.penalty > 0));
    const categoryCounts = allDeviations.reduce((acc: { [key: string]: number }, dev: any) => {
        acc[dev.category] = (acc[dev.category] || 0) + 1;
        return acc;
    }, {});
    const maxCategoryCount = Math.max(...Object.values(categoryCounts), 0);

  if (loading) {
    return <div className="flex justify-center items-center h-96"><Loader2 className="animate-spin text-slate-500" size={48} /></div>;
  }

  return (
    <div className="max-w-7xl mx-auto space-y-8">
      <h1 className="text-4xl font-bold text-slate-800">Анализ на одитите</h1>
      
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 bg-white/30 backdrop-blur-lg rounded-2xl border border-white/40">
            <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 shadow-sm">
                <Store className="text-slate-500 mr-3" size={18} />
                <select className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm appearance-none">
                    <option value="">Всички обекти</option>
                     {storeList.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
            </div>
            <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 shadow-sm">
                <Calendar className="text-slate-500 mr-3" size={18} />
                <input type="date" className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm" />
            </div>
            <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 shadow-sm">
                <Calendar className="text-slate-500 mr-3" size={18} />
                <input type="date" className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm" />
            </div>
        </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard title="Среден резултат" value={stats.avgScore} unit="%" icon={<TrendingUp size={28} className="text-white"/>} colorClass="bg-blue-500" />
        <StatCard title="Общо одити" value={stats.totalAudits} icon={<Users size={28} className="text-white"/>} colorClass="bg-indigo-500"/>
        <StatCard title="Топ отклонение" value={stats.topDeviation} icon={<AlertCircle size={28} className="text-white"/>} colorClass="bg-red-500"/>
        <StatCard title="Топ обект" value={stats.topStore} icon={<Award size={28} className="text-white"/>} colorClass="bg-green-500"/>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-8">
        <div className="lg:col-span-3 bg-white/30 backdrop-blur-2xl border border-white/40 shadow-2xl rounded-3xl p-6">
          <h3 className="text-xl font-bold text-slate-800 mb-4">Резултати по обекти</h3>
          <ResponsiveContainer width="100%" height={350}>
            <BarChart data={chartData} layout="vertical" margin={{ top: 5, right: 20, left: 10, bottom: 5 }}>
                <XAxis type="number" domain={[0, 100]} stroke="#475569" fontSize={12} />
                <YAxis type="category" dataKey="name" width={80} stroke="#475569" fontSize={12} interval={0} />
                <Tooltip contentStyle={{ background: 'rgba(255, 255, 255, 0.8)', backdropFilter: 'blur(10px)', borderRadius: '1rem', border: '1px solid rgba(255, 255, 255, 0.5)' }} />
                <Legend />
                <Bar dataKey="Среден_Резултат" fill="#4f46e5" radius={[0, 4, 4, 0]} background={{ fill: 'rgba(255,255,255,0.3)', radius: 4 }} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="lg:col-span-2 bg-white/30 backdrop-blur-2xl border border-white/40 shadow-2xl rounded-3xl p-6">
          <h3 className="text-xl font-bold text-slate-800 mb-6">Разбивка по категории</h3>
          <div className="space-y-5">
            {Object.entries(categoryCounts).sort(([,a],[,b]) => b-a).map(([cat, count] : [string, number]) => (
                <ProgressBar key={cat} label={cat} value={count} max={maxCategoryCount} colorClass="bg-red-500" />
            ))}
            {Object.keys(categoryCounts).length === 0 && <p className="text-center text-slate-500 pt-10">Няма данни за отклонения.</p>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DeepAnalytics;
