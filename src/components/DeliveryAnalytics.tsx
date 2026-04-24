'use client';

import React from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { AlertTriangle, Clock, Percent, FileText } from 'lucide-react';

const StatCard = ({ title, value, icon, colorClass, unit = '' }: { title: string, value: string | number, icon: React.ReactNode, colorClass: string, unit?: string }) => (
  <div className="bg-white/20 backdrop-blur-lg p-5 rounded-2xl flex items-center gap-4 border border-white/30 shadow-md">
    <div className={`p-3 rounded-full ${colorClass}`}>
      {icon}
    </div>
    <div>
      <p className="text-slate-600 text-sm font-medium">{title}</p>
      <p className="text-2xl font-bold text-slate-800">{value}{unit}</p>
    </div>
  </div>
);

const DeliveryAnalytics = ({ orders, lateOrders, stats }: { orders: any[], lateOrders: any[], stats: any }) => {
  if (!orders || orders.length === 0) {
    return (
      <div className="bg-white/20 backdrop-blur-2xl border border-white/30 shadow-2xl rounded-3xl p-8 max-w-6xl mx-auto text-center">
        <h2 className="text-2xl font-bold text-slate-700">Анализ на Доставки</h2>
        <p className="text-slate-500 mt-4">Няма заредени данни за показване. Моля, първо качете файл в таблото.</p>
      </div>
    );
  }

  const lateOrdersByStore = Array.isArray(lateOrders) ? lateOrders.reduce((acc, order) => {
    acc[order.store] = (acc[order.store] || 0) + 1;
    return acc;
  }, {} as { [key: string]: number }) : {};

  const chartData = Object.entries(lateOrdersByStore).map(([name, value]) => ({ name, Закъснели: value }));

  return (
    <div className="max-w-7xl mx-auto space-y-8">
      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard title="Общо поръчки" value={stats.totalOrders} icon={<FileText size={24} className="text-white" />} colorClass="bg-blue-500" />
        <StatCard title="Закъснели (над 65 мин)" value={stats.lateOrdersCount} icon={<AlertTriangle size={24} className="text-white" />} colorClass="bg-red-500" />
        <StatCard title="Процент закъснение" value={stats.latePercentage} unit="%" icon={<Percent size={24} className="text-white" />} colorClass="bg-orange-500" />
        <StatCard title="Средно време (от поръчка до вземане)" value={stats.avgPreparationTime} unit=" мин" icon={<Clock size={24} className="text-white" />} colorClass="bg-green-500" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Late Orders by Store Chart */}
        <div className="lg:col-span-2 bg-white/20 backdrop-blur-2xl border border-white/30 shadow-2xl rounded-3xl p-6">
           <h3 className="text-xl font-bold text-slate-800 mb-4">Закъснели поръчки по обекти</h3>
            <ResponsiveContainer width="100%" height={300}>
                <BarChart data={chartData} margin={{ top: 5, right: 20, left: -10, bottom: 5 }}>
                    <XAxis dataKey="name" stroke="#475569" fontSize={12} />
                    <YAxis stroke="#475569" fontSize={12} />
                    <Tooltip 
                        contentStyle={{ 
                            background: 'rgba(255, 255, 255, 0.8)',
                            backdropFilter: 'blur(10px)',
                            borderRadius: '1rem',
                            border: '1px solid rgba(255, 255, 255, 0.5)',
                            color: '#334155'
                        }}
                    />
                    <Legend />
                    <Bar dataKey="Закъснели" fill="#ef4444" radius={[4, 4, 0, 0]} />
                </BarChart>
            </ResponsiveContainer>
        </div>

        {/* Most Delayed Orders List */}
        <div className="bg-white/20 backdrop-blur-2xl border border-white/30 shadow-2xl rounded-3xl p-6">
            <h3 className="text-xl font-bold text-slate-800 mb-4">Топ 5 закъснели поръчки</h3>
            <div className="space-y-3">
                {Array.isArray(lateOrders) && [...lateOrders].sort((a, b) => b.totalMinutes - a.totalMinutes).slice(0, 5).map(order => (
                    <div key={order.orderNumber} className="bg-white/20 hover:bg-white/30 transition-colors rounded-xl p-3 flex justify-between items-center border border-white/30">
                        <div>
                            <p className="font-semibold text-slate-800">#{order.orderNumber} ({order.store})</p>
                            <p className="text-sm text-slate-600">Подготвена за: <span className="font-bold">{order.preparationTime}</span></p>
                        </div>
                        <div className="text-right">
                            <p className="font-bold text-xl text-red-500">{order.totalMinutes} мин</p>
                            <p className="text-xs text-slate-500">Общо</p>
                        </div>
                    </div>
                ))}
                 {Array.isArray(lateOrders) && lateOrders.length === 0 && (
                    <p className="text-center text-slate-500 pt-10">Няма закъснели поръчки за показване.</p>
                )}
            </div>
        </div>
      </div>
    </div>
  );
};

export default DeliveryAnalytics;
