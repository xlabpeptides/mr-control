"use client";
import React, { useState, useEffect } from "react";
import * as XLSX from 'xlsx';
import { auth, db } from "../lib/firebase";
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import Papa from "papaparse";
import Header from "../components/Header";
import PizzaLoader from "../components/PizzaLoader";
import OrderDetailModal from "../components/OrderDetailModal";
import { Calendar, Store } from "lucide-react";
import { Signal } from "../lib/types";

export default function Dashboard() {
  const [userName, setUserName] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [allSignals, setAllSignals] = useState<Signal[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<Signal | null>(null);
  const [filterStore, setFilterStore] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const [viewMode, setViewMode] = useState<"active" | "archive">("active");

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        const userRef = doc(db, "users", user.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          const userData = userSnap.data();
          if (userData.status === "pending" || userData.status === "inactive") {
            alert("Акаунтът чака одобрение.");
            await auth.signOut();
            window.location.href = "/login";
            return;
          }
          setUserName(userData.name || user.email);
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
    } finally {
      setIsProcessing(false);
    }
  };

  const deleteSignal = async (id: string) => {
    try {
      await deleteDoc(doc(db, "signals", id));
      setAllSignals(prev => prev.filter(s => s.id !== id));
      setSelectedOrder(null);
    } catch (err) { console.error(err); }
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
        
        const safeParseTime = (dStr: string) => {
           if (!dStr || dStr === "-") return NaN;
           return new Date(String(dStr).replace(/-/g, '/').replace('T', ' ')).getTime();
        };

        const lateOrders: Signal[] = (results.data as any[]).filter((row: any) => {
          const cleanRow: any = {};
          for (const key in row) {
            if (Object.prototype.hasOwnProperty.call(row, key)) cleanRow[key.trim()] = row[key];
          }
          const placed = safeParseTime(cleanRow["Order Placed At Time"]);
          const delivered = safeParseTime(cleanRow["Job Delivered At"]);
          if (isNaN(placed) || isNaN(delivered)) return false;
          const delay = Math.floor((delivered - placed) / 60000);
          row.delay = delay;
          return delay >= 65;
        }).map((row: any): Signal => {
          const cleanRow: any = {};
          for (const key in row) {
            if (Object.prototype.hasOwnProperty.call(row, key)) cleanRow[key.trim()] = row[key];
          }

          let rawDesc = String(cleanRow["Order Description"] || "");
          let cleanId = rawDesc.replace('#', '').trim();
          
          if (cleanId.includes('CODE:')) {
              const m = cleanId.match(/CODE:0*(\d+)/);
              if (m) cleanId = m[1];
          } else if (/^\d+$/.test(cleanId)) {
              cleanId = Number(cleanId).toString(); 
          } else {
             cleanId = cleanId || String(cleanRow["Order Partners Unique Internal Order ID"] || "").trim();
          }
          if (cleanId.endsWith('.0')) cleanId = cleanId.slice(0, -2);

          const instr = String(cleanRow["Special Instructions"] || "").toUpperCase();
          
          let platform = "САЙТ/КОЛ ЦЕНТЪР";
          const fleetProvider = cleanRow["FleetShare Provider Name"];
          const fleetOrderId = cleanRow["FleetShare Provider Order ID"];
          const isGlovoFleet = fleetProvider && fleetProvider.toLowerCase().includes("glovo");

          if (isGlovoFleet) {
              platform = "GLOVO";
          } else if (instr.includes(":")) {
              platform = instr.split(":")[0];
          }

          let driverName = `${cleanRow["Job Assigned Driver First Name"] || ''} ${cleanRow["Job Assigned Driver Last Name"] || ''}`.trim();
          if (!driverName && isGlovoFleet) driverName = fleetProvider;
          if (!driverName) driverName = "Липсва";

          return {
            id: cleanId || "Липсва",
            customer: cleanRow["Order Recipient Name"] || "Липсва",
            store: cleanRow["Store Name"] || "Липсва",
            driver: driverName,
            placedAt: cleanRow["Order Placed At Time"] || "-",
            pickedUpAt: cleanRow["Job Picked Up At"] || "-",
            deliveredAt: cleanRow["Job Delivered At"] || "-",
            delay: row.delay,
            createdAt: new Date().toISOString(),
            platform,
            paymentMethod: instr.includes("CASH") ? "в брой" : (instr.includes("ONLINE_PAY") ? "с карта" : "[в брой / с карта]"),
            glovoOrderId: isGlovoFleet ? fleetOrderId : null,
            orderValue: parseFloat(cleanRow["Order Grand Total Including Tax"] || "0") || 0,
            clientPhone: cleanRow["Order Recipient Phone Number"] || "",
            driverPhone: String(cleanRow["Job Assigned Driver Phone Number"] || "").replace('.0', ''),
            distance: cleanRow["Driving Distance (KM)"] || ""
          };
        });

        for (const order of lateOrders) {
          if (order.id !== "Липсва") await setDoc(doc(db, "signals", order.id), order, { merge: true });
        }
        await fetchSignals();
        e.target.value = ''; 
      }
    });
  };

  const handleKitchenUpload = (e: any) => {
    const file = e.target.files[0];
    if (!file) return;
    setIsProcessing(true);

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const data = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const text = XLSX.utils.sheet_to_csv(firstSheet);
        if (!text) { setIsProcessing(false); return; }
        
        const lines = text.split(String.fromCharCode(10));
        const headerIndex = lines.findIndex(line => line.includes('Касовата бележка №'));
        if (headerIndex === -1) { alert("Грешен формат!"); setIsProcessing(false); return; }
        
        const validCsvText = lines.slice(headerIndex).join(String.fromCharCode(10));

        const standardizeDate = (val: string) => {
            if (!val || val === "-") return "-";
            const cleanVal = String(val).replace(',', '.').trim();
            const num = Number(cleanVal);
            
            if (!isNaN(num) && num > 40000 && num < 60000) {
                const utcTime = Math.round((num - 25569) * 86400 * 1000);
                const d = new Date(utcTime);
                const pad = (n: number) => n.toString().padStart(2, '0');
                return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
            }
            
            let str = cleanVal.replace('T', ' ');
            if (str.includes('.') && str.split(' ').length >= 2) {
                const parts = str.split(' ');
                const dParts = parts[0].split('.');
                if (dParts.length === 3) {
                    return `${dParts[2]}-${dParts[1]}-${dParts[0]} ${parts[1]}`;
                }
            }
            return str;
        };

        const parseSafeTimestamp = (dateStr: string) => {
            if (!dateStr || dateStr === "-") return NaN;
            return new Date(dateStr.replace(/-/g, '/').replace('T', ' ')).getTime();
        };

        const getMin = (s: string, e: string) => {
          const d1 = parseSafeTimestamp(s);
          const d2 = parseSafeTimestamp(e);
          if (isNaN(d1) || isNaN(d2)) return "?";
          return Math.round((d2 - d1) / 60000);
        };

        Papa.parse(validCsvText, {
          header: true,
          skipEmptyLines: true,
          complete: async (results) => {
            const kitchenMap: any = {};
            let currentStore = ""; // Памет за обекта

            (results.data as any[]).forEach((row: any) => {
              const cleanRow: any = {};
              for (const key in row) { if (Object.prototype.hasOwnProperty.call(row, key)) cleanRow[key.trim()] = row[key]; }
              
              // Запомняме обекта, ако има такъв
              const rawStore = String(cleanRow["Склад"] || "").trim();
              if (rawStore && rawStore !== "-" && rawStore.toLowerCase() !== "grand total" && !rawStore.includes("Total")) {
                  currentStore = rawStore.replace(/mr\.?pizza-?/i, '').trim().toLowerCase();
              }
              
              let receiptNo = String(cleanRow["Касовата бележка №"] || "").replace(',', '.').trim();
              if (receiptNo.endsWith('.0')) receiptNo = receiptNo.slice(0, -2);

              if (receiptNo && currentStore) {
                if (!kitchenMap[receiptNo]) kitchenMap[receiptNo] = [];
                kitchenMap[receiptNo].push({
                  store: currentStore,
                  prepStart: standardizeDate(cleanRow["Време за печат за доставка"]),
                  prepEnd: standardizeDate(cleanRow["Време за приключване на готвене"]),
                  courierTake: standardizeDate(cleanRow["Време за изпращане"])
                });
              }
            });

            const updatedSignals = await Promise.all(allSignals.map(async (sig) => {
              const matches = kitchenMap[sig.id];
              if (!matches) return sig;
              
              const sigStore = sig.store.replace(/mr\.?pizza-?/i, '').trim().toLowerCase();
              let pMatches = matches.filter((m: any) => m.store.includes(sigStore) || sigStore.includes(m.store));
              if (pMatches.length === 0) pMatches = matches;
              
              let bestMatch = pMatches[0];
              let minDiff = Infinity;
              
              const sigTimeStr = standardizeDate(sig.placedAt);
              const sigTime = parseSafeTimestamp(sigTimeStr);

              pMatches.forEach((m: any) => {
                const kTime = parseSafeTimestamp(m.prepStart);
                if (!isNaN(sigTime) && !isNaN(kTime)) {
                  const diff = Math.abs(sigTime - kTime);
                  if (diff < minDiff) { minDiff = diff; bestMatch = m; }
                }
              });

              const updatedSig = { 
                ...sig, 
                prepStart: bestMatch.prepStart, 
                prepEnd: bestMatch.prepEnd, 
                courierTake: bestMatch.courierTake, 
                prepDuration: getMin(bestMatch.prepStart, bestMatch.prepEnd), 
                waitDuration: getMin(bestMatch.prepEnd, bestMatch.courierTake) 
              };
              
              await setDoc(doc(db, "signals", sig.id), updatedSig, { merge: true });
              return updatedSig;
            }));

            setAllSignals(updatedSignals);
            setIsProcessing(false);
            alert("Данните са обединени успешно!");
          }
        });
      } catch (error) { setIsProcessing(false); }
    };
    reader.readAsArrayBuffer(file);
  };

  const todayStr = new Date().toISOString().split('T')[0];
  const currentSignals = allSignals.filter(s => {
    const isToday = s.createdAt && s.createdAt.startsWith(todayStr);
    const matchView = viewMode === "active" ? isToday : !isToday;
    const matchStore = filterStore ? s.store === filterStore : true;
    const matchDate = filterDate ? s.placedAt.includes(filterDate) : true;
    return matchView && matchStore && matchDate;
  }).sort((a, b) => {
      const tA = new Date(a.placedAt.replace(/-/g, '/').replace('T', ' ')).getTime();
      const tB = new Date(b.placedAt.replace(/-/g, '/').replace('T', ' ')).getTime();
      return tB - tA;
  });

  return (
    <>
      <Header userName={userName} />
      {isProcessing ? (
        <div className="flex justify-center items-center min-h-[60vh]"><PizzaLoader /></div>
      ) : (
        <div className="mt-10 px-4 max-w-7xl mx-auto pb-20">
          <div className="flex flex-col sm:flex-row gap-4 mb-8">
            <label className="cursor-pointer bg-blue-600 text-white px-6 py-4 rounded-xl shadow-md hover:bg-blue-700 transition-all font-bold text-center flex-1 flex items-center justify-center gap-2">
              1. Качи Доставки (Captain)
              <input type="file" accept=".csv" onChange={handleFileUpload} className="hidden" />
            </label>
            <label className="cursor-pointer bg-emerald-500 text-white px-6 py-4 rounded-xl shadow-md hover:bg-emerald-600 transition-all font-bold text-center flex-1 flex items-center justify-center gap-2">
              2. Качи Кухня (Syrve)
              <input type="file" accept=".xlsx, .xls, .csv" onChange={handleKitchenUpload} className="hidden" />
            </label>
          </div>

          <div className="bg-white/30 backdrop-blur-xl rounded-2xl p-6 border border-white/50 shadow-xl">
            <div className="flex flex-col md:flex-row gap-4 mb-8">
              <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 flex-1 shadow-sm">
                <Store className="text-blue-500 mr-2" size={18} />
                <select className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm" value={filterStore} onChange={(e) => setFilterStore(e.target.value)}>
                  <option value="">Всички обекти</option>
                  {Array.from(new Set(allSignals.map(s => s.store))).filter(Boolean).map((s, i) => <option key={i} value={s as string}>{s as string}</option>)}
                </select>
              </div>
              <div className="flex items-center bg-white/50 border border-white/60 rounded-xl px-4 py-2 flex-1 shadow-sm">
                <Calendar className="text-blue-500 mr-2" size={18} />
                <input type="date" className="bg-transparent w-full outline-none text-slate-700 font-semibold text-sm" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} />
              </div>
            </div>

            <div className="flex gap-2 mb-8">
              <button onClick={() => setViewMode("active")} className={`px-6 py-2 rounded-lg font-bold text-sm transition-all ${viewMode === "active" ? "bg-blue-600 text-white shadow-md" : "bg-white/60 text-slate-500"}`}>Днешни</button>
              <button onClick={() => setViewMode("archive")} className={`px-6 py-2 rounded-lg font-bold text-sm transition-all ${viewMode === "archive" ? "bg-blue-600 text-white shadow-md" : "bg-white/60 text-slate-500"}`}>Архив</button>
            </div>

            <h2 className="text-xl font-bold text-slate-800 mb-6 px-1 uppercase tracking-tight">Закъснели поръчки ({currentSignals.length})</h2>
            {currentSignals.map((order, idx) => (
              <div key={idx} onClick={() => setSelectedOrder(order)} className="bg-white/60 hover:bg-white/90 transition-all cursor-pointer rounded-xl p-4 mb-3 flex flex-col sm:flex-row items-center justify-between border border-white/40 shadow-sm hover:shadow-md group">
                <div className="flex flex-col text-left w-full sm:w-1/3">
                  <span className="font-bold text-slate-700">{order.store}</span>
                  <span className="text-[10px] font-semibold text-slate-500 tracking-tight">{order.placedAt}</span>
                </div>
                
                <div className="flex flex-col items-center py-2 sm:py-0 w-full sm:w-1/3">
                   <span className="text-slate-800 font-bold text-lg">#{order.id}</span>
                   {order.glovoOrderId && (
                      <div className="flex flex-col items-center mt-1">
                        <span className="bg-orange-500 text-white text-[9px] px-3 py-0.5 rounded-full font-bold shadow-sm uppercase tracking-wider animate-pulse">Glovo Куриер</span>
                        <span className="text-[10px] text-orange-600 font-bold mt-0.5">{order.glovoOrderId}</span>
                      </div>
                   )}
                </div>

                <div className="flex justify-end w-full sm:w-1/3 items-center gap-3">
                  <div className="text-right hidden md:block">
                    <p className="text-[10px] font-bold text-slate-400 uppercase">Шофьор</p>
                    <p className="text-xs font-bold text-slate-600">{order.driver}</p>
                  </div>
                  <span className="bg-red-500 text-white px-4 py-1.5 rounded-full font-bold text-sm shadow-md group-hover:scale-105 transition-transform">{order.delay} мин</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {selectedOrder && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} onDelete={deleteSignal} isAdmin={isAdmin} />}
    </>
  );
}