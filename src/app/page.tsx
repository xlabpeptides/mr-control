"use client";
import React, { useState, useEffect, useRef } from "react";
import { auth, db } from "../lib/firebase";
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import Papa from "papaparse";
import Header from "../components/Header";
import PizzaLoader from "../components/PizzaLoader";
import OrderDetailModal from "../components/OrderDetailModal";
import { UploadCloud, Calendar, Store } from "lucide-react";
import { Signal } from "../lib/types";

// Define CsvRow interface based on expected CSV headers
interface CsvRow {
  [key: string]: any;
  delay?: number; // Optional delay property
}

function getCol(row: CsvRow, header: string): any {
  const key = Object.keys(row).find(k => k.trim().toUpperCase() === header.toUpperCase());
  return key ? row[key] : undefined;
}

export default function Dashboard() {
  const [userName, setUserName] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<Signal | null>(null);
  const [filterStore, setFilterStore] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [viewMode, setViewMode] = useState<"active" | "archive">("active");

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        const userRef = doc(db, "users", user.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          const userData = userSnap.data();
          if (userData.status === "pending" || userData.status === "inactive") {
            alert("Вашият акаунт чака одобрение от администратор или е деактивиран.");
            await auth.signOut();
            window.location.href = "/login";
            return;
          }
          setUserName(userData.name ? userData.name : user.email);
          if (userData.role === 'Администратор' || user.email === 'e.georgiev@mrpizza.bg') {
            setIsAdmin(true);
          }
        }
        fetchSignals();
      } else {
        window.location.href = "/login";
      }
    });
    return () => unsubscribe();
  }, []);

  const fetchSignals = async () => {
    setIsProcessing(true);
    try {
      const querySnapshot = await getDocs(collection(db, "signals"));
      const data = querySnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })) as Signal[];
      setSignals(data);
    } finally {
      setIsProcessing(false);
    }
  };

  const deleteSignal = async (id: string) => {
    console.log("Delete triggered directly for ID:", id);
    try {
      await deleteDoc(doc(db, "signals", id));
      setSignals(prev => prev.filter(s => s.id !== id));
      setSelectedOrder(null);
    } catch (err) {
      console.error("Delete failed", err);
      alert("Грешка при изтриване на сигнала от базата данни.");
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsProcessing(true);

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      complete: async (results) => {

        const lateOrders: Signal[] = (results.data as any[]).filter((row: any) => {
          const cleanRow: CsvRow = {};
          for (const key in row) {
            if (Object.prototype.hasOwnProperty.call(row, key)) {
              cleanRow[key.trim()] = row[key];
            }
          }
          const placed = new Date(cleanRow["Order Placed At Time"]).getTime();
          const delivered = new Date(cleanRow["Job Delivered At"]).getTime();
          if (isNaN(placed) || isNaN(delivered)) return false;
          const delay = Math.floor((delivered - placed) / 60000);
          row.delay = delay;
          return delay >= 66;
        }).map((row: any): Signal => {
          const cleanRow: CsvRow = {};
          for (const key in row) {
            if (Object.prototype.hasOwnProperty.call(row, key)) {
              cleanRow[key.trim()] = row[key];
            }
          }

          const cleanId = (cleanRow["Order Description"] || cleanRow["Order Partners Unique Internal Order ID"] || "").replace('#', '').trim();
          
          // 1. Get Special Instructions
      const instr = String(cleanRow["Special Instructions"] || "").toUpperCase();
      let platform = "САЙТ/КОЛ ЦЕНТЪР";
      if (instr.includes(":")) platform = instr.split(":")[0];
      
      // 2. Determine Payment Method (Check dedicated column first, fallback to instructions)
      let paymentMethod = "неизвестно";
      const explicitPayment = String(getCol(cleanRow, "Payment Method") || "").toUpperCase();
      
      if (explicitPayment.includes("CASH")) {
        paymentMethod = "в брой";
      } else if (explicitPayment.includes("CARD")) {
        paymentMethod = "с карта";
      } else if (instr.includes("CASH")) {
        paymentMethod = "в брой";
      } else if (instr.includes("ONLINE_PAY")) {
        paymentMethod = "с карта";
      }
        
          const glovoProvider = cleanRow["FleetShare Provider Name"];
          const glovoOrderId = glovoProvider ? cleanRow["FleetShare Provider Order ID"] : null;
        
          const orderValueRaw = cleanRow["Order Grand Total Including Tax"] || "0";
          const clientPhone = cleanRow["Order Recipient Phone Number"] ? String(cleanRow["Order Recipient Phone Number"]) : "";
          const driverPhone = cleanRow["Job Assigned Driver Phone Number"] ? String(cleanRow["Job Assigned Driver Phone Number"]).replace('.0', '') : "";
          const distance = cleanRow["Driving Distance (KM)"] ? String(cleanRow["Driving Distance (KM)"]) : "";

          return {
            id: cleanId || "Липсва",
            customer: cleanRow["Order Recipient Name"] || "Липсва",
            store: cleanRow["Store Name"] || "Липсва",
            driver: `${cleanRow["Job Assigned Driver First Name"] || ''} ${cleanRow["Job Assigned Driver Last Name"] || ''}`.trim() || "Липсва",
            placedAt: cleanRow["Order Placed At Time"] || "-",
            pickedUpAt: cleanRow["Job Picked Up At"] || "-",
            deliveredAt: cleanRow["Job Delivered At"] || "-",
            delay: row.delay,
            createdAt: new Date().toISOString(),
            platform,
            paymentMethod,
            glovoOrderId,
            orderValue: parseFloat(orderValueRaw) || 0,
            clientPhone: clientPhone,
            driverPhone: driverPhone,
            distance: distance
          };
        });

        for (const order of lateOrders) {
          if (order.id !== "Липсва") await setDoc(doc(db, "signals", order.id), order);
        }
        await fetchSignals();
        e.target.value = ''; 
      }
    });
  };

  const uniqueStores = Array.from(new Set(signals.map(s => s.store))).filter(Boolean);
  
  const todayStr = new Date().toISOString().split('T')[0];
  
  const filteredSignals = signals.filter(s => {
    const isToday = s.createdAt && s.createdAt.startsWith(todayStr);
    const matchView = viewMode === "active" ? isToday : !isToday;
    
    const matchStore = filterStore ? s.store === filterStore : true;
    const matchDate = filterDate && s.placedAt ? s.placedAt.includes(filterDate) : true;
    
    return matchView && matchStore && matchDate;
  }).sort((a, b) => {
    const timeA = a.placedAt ? new Date(a.placedAt).getTime() : 0;
    const timeB = b.placedAt ? new Date(b.placedAt).getTime() : 0;
    return timeB - timeA;
  });

  return (
    <>
      <Header userName={userName} />
      {isProcessing ? (
        <div className="flex justify-center items-center min-h-[60vh]"><PizzaLoader /></div>
      ) : (
        <div className="mt-10">
          <div 
            className="relative z-0 mb-10 p-6 sm:p-10 border-2 border-dashed border-blue-400 rounded-3xl bg-white/30 backdrop-blur-xl flex flex-col items-center justify-center cursor-pointer hover:bg-white/40 transition-all shadow-lg"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadCloud className="w-16 h-16 text-blue-600 mb-4 drop-shadow-md" />
            <h3 className="text-xl sm:text-2xl font-bold text-slate-800 text-center">Кликни за качване на CSV репорт</h3>
            <p className="text-slate-600 mt-2 font-medium">Системата ще филтрира закъснения над 65+ минути</p>
            <input type="file" accept=".csv" ref={fileInputRef} onChange={handleFileUpload} className="hidden" />
          </div>

          {(signals.length > 0) && (
            <div className="bg-white/20 backdrop-blur-3xl rounded-3xl p-8 border border-white/60 shadow-2xl">
              <div className="flex flex-col md:flex-row gap-4 mb-8">
                <div className="flex items-center bg-white/40 backdrop-blur-xl border border-white/60 rounded-2xl px-4 py-3 shadow-sm w-full md:w-1/3">
                  <Store className="text-blue-500 mr-3" size={20} />
                  <select 
                    className="bg-transparent w-full outline-none text-slate-700 font-medium"
                    value={filterStore}
                    onChange={(e) => setFilterStore(e.target.value)}
                  >
                    <option value="">Всички обекти</option>
                    {uniqueStores.map((store, i) => <option key={i} value={store as string}>{store as string}</option>)}
                  </select>
                </div>
    
                <div className="flex items-center bg-white/40 backdrop-blur-xl border border-white/60 rounded-2xl px-4 py-3 shadow-sm w-full md:w-1/3">
                  <Calendar className="text-blue-500 mr-3" size={20} />
                  <input 
                    type="date" 
                    className="bg-transparent w-full outline-none text-slate-700 font-medium"
                    value={filterDate}
                    onChange={(e) => setFilterDate(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex gap-3 mb-8">
                <button 
                  onClick={() => setViewMode("active")} 
                  className={`px-8 py-2.5 rounded-xl font-extrabold transition-all duration-300 ${viewMode === "active" ? "bg-blue-600 text-white shadow-lg shadow-blue-500/30" : "bg-white/50 text-slate-600 hover:bg-white/80 border border-white/60"}`}
                >
                  Активни
                </button>
                <button 
                  onClick={() => setViewMode("archive")} 
                  className={`px-8 py-2.5 rounded-xl font-extrabold transition-all duration-300 ${viewMode === "archive" ? "bg-blue-600 text-white shadow-lg shadow-blue-500/30" : "bg-white/50 text-slate-600 hover:bg-white/80 border border-white/60"}`}
                >
                  Архив
                </button>
              </div>
              <h2 className="text-3xl font-extrabold text-slate-800 mb-6 drop-shadow-sm">Закъснели поръчки ({filteredSignals.length})</h2>
              {filteredSignals.map((order, idx) => (
                <div 
                  key={idx} 
                  onClick={() => setSelectedOrder(order)}
                  className="bg-white/50 odd:bg-white/30 hover:bg-white/80 transition-all duration-300 transform hover:-translate-y-1 hover:scale-[1.01] hover:shadow-xl cursor-pointer rounded-2xl p-5 mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-white/40 group relative"
                >
                  <span className="text-lg font-bold text-slate-700 w-full sm:w-auto">
                    Обект: {order.store} | {order.placedAt.split(' ')[0]}
                  </span>
                  <span className="text-lg text-slate-600 font-semibold w-full sm:w-auto text-left sm:text-center flex items-center justify-start sm:justify-center gap-2">
                    Поръчка #{order.id}
                    {order.glovoOrderId && (
                      <span className="bg-orange-500 text-white text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider shadow-sm">
                        GLOVO
                      </span>
                    )}
                  </span>
                  <div className="w-full sm:w-auto flex justify-start sm:justify-end items-center gap-4 relative z-10">
                    <span className="bg-red-500 text-white px-5 py-2 rounded-full font-extrabold shadow-lg">
                      {order.delay} мин
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {selectedOrder && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} onDelete={deleteSignal} isAdmin={isAdmin} />}
    </>
  );
}
