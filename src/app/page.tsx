"use client";
import React, { useState, useEffect, useRef } from "react";
import * as XLSX from 'xlsx';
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
  const [allSignals, setAllSignals] = useState<Signal[]>([]);
  const [filteredSignals, setFilteredSignals] = useState<Signal[]>([]);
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
      setAllSignals(data);
      // Initialize filtered signals with all signals
      setFilteredSignals(data); 
    } finally {
      setIsProcessing(false);
    }
  };

  const deleteSignal = async (id: string) => {
    console.log("Delete triggered directly for ID:", id);
    try {
      await deleteDoc(doc(db, "signals", id));
      setAllSignals(prev => prev.filter(s => s.id !== id));
      setFilteredSignals(prev => prev.filter(s => s.id !== id));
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
          
          const instr = String(cleanRow["Special Instructions"] || "").toUpperCase();
          let platform = "САЙТ/КОЛ ЦЕНТЪР";
          if (instr.includes(":")) platform = instr.split(":")[0];
          
          let paymentMethod = "";
          if (instr.includes("CASH")) {
            paymentMethod = "в брой";
          } else if (instr.includes("ONLINE_PAY")) {
            paymentMethod = "с карта";
          } else if (platform === "САЙТ/КОЛ ЦЕНТЪР") {
            paymentMethod = "[в брой / с карта]";
          } else {
            paymentMethod = "[неизвестно]";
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

  const handleKitchenUpload = (e: any) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const text = XLSX.utils.sheet_to_csv(firstSheet);
        
        if (!text) return;
        
        const lines = text.split(String.fromCharCode(10));
        const headerIndex = lines.findIndex(line => line.includes('Касовата бележка №'));
        if (headerIndex === -1) {
          alert("Грешен формат! Не е открита колона 'Касовата бележка №'.");
          return;
        }
        
        const validCsvText = lines.slice(headerIndex).join(String.fromCharCode(10));

        const getMinutes = (start: string, end: string) => {
          if (!start || !end || start === "-" || end === "-") return "?";
          const diff = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000);
          return isNaN(diff) ? "?" : diff;
        };

        Papa.parse(validCsvText, {
          header: true,
          skipEmptyLines: true,
          complete: (results) => {
            const kitchenMap: any = {};
            
            // 1. Group all kitchen records by receipt number (since they repeat daily)
            (results.data as any[]).forEach((row: any) => {
              const cleanRow: any = {};
              for (const key in row) {
                if (Object.prototype.hasOwnProperty.call(row, key)) {
                  cleanRow[key.trim()] = row[key];
                }
              }
              
              const receiptNo = String(cleanRow["Касовата бележка №"] || "").trim();
              if (receiptNo) {
                if (!kitchenMap[receiptNo]) kitchenMap[receiptNo] = [];
                kitchenMap[receiptNo].push({
                  prepStart: cleanRow["Време за печат за доставка"] || "-",
                  prepEnd: cleanRow["Време за приключване на готвене"] || "-",
                  courierTake: cleanRow["Време за изпращане"] || "-"
                });
              }
            });

            // 2. Smart inject matching the exact day/time
            const injectKitchenData = (prevSignals: any[]) => {
                const updatedSignals = prevSignals.map(sig => {
                    const matches = kitchenMap[sig.id];
                    if (!matches) return sig;

                    // Smart matching: find the kitchen record closest to order time
                    let bestMatch = matches[0];
                    let minDiff = Infinity;
                    const sigTime = new Date(sig.placedAt || sig.createdAt).getTime();

                    matches.forEach((m: any) => {
                      const kTime = new Date(m.prepStart).getTime();
                      const diff = Math.abs(sigTime - kTime);
                      if (diff < minDiff) {
                        minDiff = diff;
                        bestMatch = m;
                      }
                    });

                    const updatedSig = { 
                      ...sig, 
                      prepStart: bestMatch.prepStart, 
                      prepEnd: bestMatch.prepEnd, 
                      courierTake: bestMatch.courierTake, 
                      prepDuration: getMinutes(bestMatch.prepStart, bestMatch.prepEnd), 
                      waitDuration: getMinutes(bestMatch.prepEnd, bestMatch.courierTake) 
                    };

                    // PERSISTENCE: Save the enriched signal back to Firebase
                    const sigRef = doc(db, "signals", sig.id);
                    setDoc(sigRef, updatedSig, { merge: true });
                    
                    return updatedSig;
                });

                return updatedSignals;
            };

            setAllSignals(prev => {
                const updated = injectKitchenData(prev);
                setFilteredSignals(updated);
                return updated;
            });
            alert("Данните от кухнята (Syrve) са анализирани и обединени по точен час!");
          }
        });
      } catch (error) {
        console.error("Error reading Excel:", error);
        alert("Грешка при четене на Ексел файла.");
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const uniqueStores = Array.from(new Set(allSignals.map(s => s.store))).filter(Boolean);
  
  const todayStr = new Date().toISOString().split('T')[0];
  
  const currentFilteredSignals = allSignals.filter(s => {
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
          <div className="flex flex-col sm:flex-row gap-4 mb-8">
            <label className="cursor-pointer bg-blue-600 text-white px-6 py-3 rounded-2xl shadow-lg shadow-blue-600/20 hover:bg-blue-700 hover:shadow-blue-600/40 hover:-translate-y-0.5 active:translate-y-0 transition-all font-bold text-center flex-1 border border-blue-500/50">
              1. Качи Главен Репорт (Доставки)
              <input type="file" accept=".csv" onChange={handleFileUpload} className="hidden" />
            </label>
            <label className="cursor-pointer bg-emerald-500 text-white px-6 py-3 rounded-2xl shadow-lg shadow-emerald-500/20 hover:bg-emerald-600 hover:shadow-emerald-500/40 hover:-translate-y-0.5 active:translate-y-0 transition-all font-bold text-center flex-1 border border-emerald-400/50">
              2. Качи Справка (Кухня Syrve)
              <input type="file" accept=".xlsx, .xls, .csv" onChange={handleKitchenUpload} className="hidden" />
            </label>
          </div>

          {(allSignals.length > 0) && (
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
              <h2 className="text-3xl font-extrabold text-slate-800 mb-6 drop-shadow-sm">Закъснели поръчки ({currentFilteredSignals.length})</h2>
              {currentFilteredSignals.map((order, idx) => (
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
