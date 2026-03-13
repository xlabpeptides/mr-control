'use client';
import React, { useState, useEffect, useRef } from "react";
import { auth, db } from "../lib/firebase";
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import Papa from "papaparse";
import Header from "../components/Header";
import PizzaLoader from "../components/PizzaLoader";
import OrderDetailModal from "../components/OrderDetailModal";
import { UploadCloud, Calendar, Store } from "lucide-react";

export default function Dashboard() {
  const [userName, setUserName] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [signals, setSignals] = useState<any[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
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
      const data = querySnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
      setSignals(data);
    } finally {
      setIsProcessing(false);
    }
  };

  const deleteSignal = async (id: string) => {
    console.log("Delete triggered directly for ID:", id);
    try {
      // 1. Delete from Firestore immediately
      await deleteDoc(doc(db, "signals", id));
      
      // 2. Update local state to remove the row
      setSignals(prev => prev.filter(s => s.id !== id));
      
      // 3. Close the modal automatically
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
        const lateOrders = results.data.filter((row: any) => {
          const placed = new Date(row["Order Placed At Time"]).getTime();
          const delivered = new Date(row["Job Delivered At"]).getTime();
          if (isNaN(placed) || isNaN(delivered)) return false;
          const delay = Math.floor((delivered - placed) / 60000);
          row.delay = delay;
          return delay >= 66;
        }).map((row: any) => {
          let cleanId = row["Order Description"] ? row["Order Description"].replace('#', '').trim() : row["Order Partners Unique Internal Order ID"];
          return {
            id: cleanId || "Липсва",
            customer: row["Order Recipient Name"] || "Липсва",
            store: row["Store Name"] || "Липсва",
            driver: `${row["Job Assigned Driver First Name"] || ''} ${row["Job Assigned Driver Last Name"] || ''}`.trim() || "Липсва",
            placedAt: row["Order Placed At Time"] || "-",
            pickedUpAt: row["Job Picked Up At"] || "-",
            deliveredAt: row["Job Delivered At"] || "-",
            delay: row.delay,
            createdAt: new Date().toISOString(),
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
    // If the signal was created today, it is active. Otherwise, it is archive.
    // Older signals without createdAt fallback to archive.
    const isToday = s.createdAt && s.createdAt.startsWith(todayStr);
    const matchView = viewMode === "active" ? isToday : !isToday;
    
    const matchStore = filterStore ? s.store === filterStore : true;
    const matchDate = filterDate ? s.placedAt.includes(filterDate) : true;
    
    return matchView && matchStore && matchDate;
  }).sort((a, b) => {
    // Sort descending by actual order time
    const timeA = new Date(a.placedAt).getTime();
    const timeB = new Date(b.placedAt).getTime();
    return (isNaN(timeB) ? 0 : timeB) - (isNaN(timeA) ? 0 : timeA);
  });

  return (
    <>
      <Header userName={userName} />
      {isProcessing ? (
        <div className="flex justify-center items-center min-h-[60vh]"><PizzaLoader /></div>
      ) : (
        <div className="mt-10">
          <div 
            className="mb-10 p-10 border-2 border-dashed border-blue-400 rounded-3xl bg-white/30 backdrop-blur-xl flex flex-col items-center justify-center cursor-pointer hover:bg-white/40 transition-all shadow-lg"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadCloud className="w-16 h-16 text-blue-600 mb-4 drop-shadow-md" />
            <h3 className="text-2xl font-bold text-slate-800">Кликни за качване на CSV репорт</h3>
            <p className="text-slate-600 mt-2 font-medium">Системата ще филтрира закъснения над 66 минути</p>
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
                  className="bg-white/50 odd:bg-white/30 hover:bg-white/80 transition-all duration-300 transform hover:-translate-y-1 hover:scale-[1.01] hover:shadow-xl cursor-pointer rounded-2xl p-5 mb-4 flex justify-between items-center border border-white/40 group relative"
                >
                  <span className="text-lg font-bold text-slate-700 w-1/3">
                    Обект: {order.store} | {order.placedAt.split(' ')[0]}
                  </span>
                  <span className="text-lg text-slate-600 font-semibold w-1/3 text-center">
                    Поръчка #{order.id}
                  </span>
                  <div className="w-1/3 flex justify-end items-center gap-4 relative z-10">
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
      {selectedOrder && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} onDelete={(id) => deleteSignal(id)} isAdmin={isAdmin} />}
    </>
  );
}
