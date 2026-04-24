'use client';
import React, { useState } from "react";
import PizzaLoader from "@/components/PizzaLoader";
import OrderDetailModal from "@/components/OrderDetailModal";
import { Calendar, Store, Upload } from "lucide-react";
import { Signal } from "@/lib/types";

interface DeliveriesModuleProps {
  signals: Signal[];
  isProcessing: boolean;
  onFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onKitchenUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  fetchSignals: () => void;
  userRole?: string;
}

export default function DeliveriesModule({ signals, isProcessing, onFileUpload, onKitchenUpload, fetchSignals, userRole }: DeliveriesModuleProps) {
  const [selectedOrder, setSelectedOrder] = useState<Signal | null>(null);
  const [filterStore, setFilterStore] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const [viewMode, setViewMode] = useState<"active" | "archive">("active");

  const todayStr = new Date().toISOString().split('T')[0];
  const currentSignals = signals.filter(s => {
    const isToday = s.createdAt && s.createdAt.startsWith(todayStr);
    const matchView = viewMode === "active" ? isToday : !isToday;
    const matchStore = filterStore ? s.store === filterStore : true;
    const matchDate = filterDate ? (s.placedAt && s.placedAt.startsWith(filterDate)) : true;
    return matchView && matchStore && matchDate;
  });

  return (
    <>
      {isProcessing ? (
        <div className="flex justify-center items-center min-h-[60vh]"><PizzaLoader /></div>
      ) : (
        <div className="max-w-7xl mx-auto pb-20">
          <div className="flex flex-col sm:flex-row gap-4 mb-8">
            <label className="cursor-pointer bg-blue-600 text-white px-6 py-4 rounded-xl shadow-lg hover:bg-blue-700 transition-all font-bold text-center flex-1 flex items-center justify-center gap-3 transform hover:scale-105">
              <Upload size={20}/> 1. Качи Captain CSV
              <input type="file" accept=".csv" onChange={onFileUpload} className="hidden" />
            </label>
            <label className="cursor-pointer bg-emerald-500 text-white px-6 py-4 rounded-xl shadow-lg hover:bg-emerald-600 transition-all font-bold text-center flex-1 flex items-center justify-center gap-3 transform hover:scale-105">
              <Upload size={20}/> 2. Качи Syrve XLS
              <input type="file" accept=".xlsx, .xls, .csv" onChange={onKitchenUpload} className="hidden" />
            </label>
          </div>

          <div className="bg-white/20 backdrop-blur-2xl border border-white/30 shadow-2xl rounded-3xl p-6">
            <div className="flex flex-col md:flex-row gap-4 mb-6">
              <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 flex-1 shadow-sm">
                <Store className="text-slate-500 mr-3" size={18} />
                <select className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm appearance-none" value={filterStore} onChange={(e) => setFilterStore(e.target.value)}>
                  <option value="">Всички обекти</option>
                  {Array.from(new Set(signals.map(s => s.store))).filter(Boolean).map((s, i) => <option key={i} value={s as string}>{s as string}</option>)}
                </select>
              </div>
              <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 flex-1 shadow-sm">
                <Calendar className="text-slate-500 mr-3" size={18} />
                <input type="date" className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} />
              </div>
            </div>

            <div className="flex gap-2 mb-6 border-b border-white/30 pb-6">
              <button onClick={() => setViewMode("active")} className={`px-6 py-2 rounded-lg font-bold text-sm transition-all ${viewMode === "active" ? "bg-blue-600 text-white shadow-md" : "bg-white/50 text-slate-600"}`}>Днешни</button>
              <button onClick={() => setViewMode("archive")} className={`px-6 py-2 rounded-lg font-bold text-sm transition-all ${viewMode === "archive" ? "bg-blue-600 text-white shadow-md" : "bg-white/50 text-slate-600"}`}>Архив</button>
            </div>

            <h2 className="text-xl font-bold text-slate-800 mb-5 px-1 uppercase tracking-wider">Закъснели поръчки <span className="text-slate-500">({currentSignals.length})</span></h2>
            {currentSignals.map((order) => (
              <div key={order.id} onClick={() => setSelectedOrder(order)} className="bg-white/30 hover:bg-white/40 transition-all cursor-pointer rounded-2xl p-4 mb-3 flex flex-col sm:flex-row items-center justify-between border border-white/40 shadow-sm hover:shadow-lg hover:border-white/60 group">
                 <div className="flex items-center gap-4 w-full sm:w-1/3">
                    <span className="font-bold text-slate-700 text-lg">{order.store}</span>
                    <span className="text-xs font-semibold text-slate-500 tracking-tight">({order.placedAt.split(' ')[1]})</span>
                </div>
                
                <div className="flex flex-col items-center py-2 sm:py-0 w-full sm:w-1/3">
                   <span className="text-slate-800 font-bold text-2xl">#{order.id}</span>
                   {order.glovoOrderId && (
                      <div className="flex flex-col items-center mt-1">
                        <span className="bg-orange-500 text-white text-[9px] px-3 py-0.5 rounded-full font-bold shadow-sm uppercase tracking-wider animate-pulse">Glovo</span>
                      </div>
                   )}
                </div>

                <div className="flex justify-end w-full sm:w-1/3 items-center gap-4">
                   <div className="text-right hidden xl:block">
                    <p className="text-xs font-bold text-slate-500 uppercase">Шофьор</p>
                    <p className="text-sm font-bold text-slate-700">{order.driver}</p>
                  </div>
                  <span className="bg-red-500 text-white px-5 py-2 rounded-full font-bold text-lg shadow-md group-hover:scale-105 transition-transform">{order.delay} мин</span>
                </div>
              </div>
            ))}
             {currentSignals.length === 0 && (
                <div className="text-center py-12">
                    <p className="text-slate-500 font-medium">Няма закъснели поръчки за избраните филтри.</p>
                </div>
            )}
          </div>
        </div>
      )}
      {selectedOrder && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} onDelete={fetchSignals} isAdmin={userRole === "Администратор"} />}
    </>
  );
}
