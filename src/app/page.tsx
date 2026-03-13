'use client';
import React, { useState, useEffect, useRef } from "react";
import { auth, db } from "../lib/firebase";
import { doc, getDoc, setDoc, collection, getDocs, deleteDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import Papa from "papaparse";
import Header from "../components/Header";
import PizzaLoader from "../components/PizzaLoader";
import OrderDetailModal from "../components/OrderDetailModal";
import { UploadCloud, AlertCircle, Trash } from "lucide-react";

const calculateDelay = (startStr: string, endStr: string) => {
  const start = new Date(startStr).getTime();
  const end = new Date(endStr).getTime();
  if (isNaN(start) || isNaN(end)) return 0;
  return Math.floor((end - start) / 60000); // 60000 ms in a minute
};

export default function Dashboard() {
  const [userName, setUserName] = useState<string | null>(null);
  const [signals, setSignals] = useState<any[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [debugMsg, setDebugMsg] = useState<string | null>(null);
  const [filterStore, setFilterStore] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchSignals = async () => {
    const signalsCollection = collection(db, "signals");
    const signalsSnapshot = await getDocs(signalsCollection);
    const signalsList = signalsSnapshot.docs.map(doc => doc.data());
    setSignals(signalsList);
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const userRef = doc(db, "users", user.uid);
          const userSnap = await getDoc(userRef);
          if (userSnap.exists() && userSnap.data().name) {
            setUserName(userSnap.data().name);
          } else {
            await setDoc(userRef, { name: "Евгени Георгиев", email: user.email, role: "Контролинг" }, { merge: true });
            setUserName("Евгени Георгиев");
          }
          fetchSignals();
        } catch (err) {
          setUserName(user.email);
        }
      } else {
        window.location.href = "/login";
      }
    });
    return () => unsubscribe();
  }, []);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsProcessing(true);
    setDebugMsg(null);

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      complete: async (results) => {
        try {
          if (!results.data || results.data.length === 0) {
            setDebugMsg("Файлът е празен или не може да се прочете.");
            setIsProcessing(false);
            return;
          }

          const rawHeaders = Object.keys(results.data[0] || {}).join(" | ");

          const lateOrders = results.data.filter((row: any) => {
            const delay = calculateDelay(row["Order Placed At Time"], row["Job Delivered At"]);
            row.delay = delay;
            return delay >= 66;
          }).map((row: any) => {
            const driverFirstName = row["Job Assigned Driver First Name"] || "";
            const driverLastName = row["Job Assigned Driver Last Name"] || "";
            const driverFullName = `${driverFirstName} ${driverLastName}`.trim();
            
            let cleanId = row["Order Description"] ? row["Order Description"].replace('#', '').trim() : row["Order Partners Unique Internal Order ID"];

            return {
              id: cleanId || `fallback-${Date.now()}`,
              customer: row["Order Recipient Name"] || "Липсва Име",
              store: row["Store Name"] || "Липсва Обект",
              driver: driverFullName || "Липсва шофьор",
              placedAt: row["Order Placed At Time"] || "-",
              pickedUpAt: row["Job Picked Up At"] || "-",
              deliveredAt: row["Job Delivered At"] || "-",
              delay: row.delay
            };
          });

          if (lateOrders.length === 0) {
            setDebugMsg(`Не са открити закъснения над 66 минути. Видяни колони в файла: ${rawHeaders}`);
          } else {
            for (const order of lateOrders) {
              await setDoc(doc(db, 'signals', order.id.toString()), order, { merge: true });
            }
            await fetchSignals(); // Refresh list from Firestore
            setDebugMsg(null);
          }
        } catch (err: any) {
          setDebugMsg("Грешка при обработка: " + err.message);
        }
        setIsProcessing(false);
        e.target.value = ''; 
      },
      error: (error) => {
        setDebugMsg("Грешка при четене на CSV: " + error.message);
        setIsProcessing(false);
      }
    });
  };

  const deleteSignal = async (id: string) => {
    if (window.confirm('Сигурен ли сте, че искате да изтриете този сигнал?')) {
      try {
        await deleteDoc(doc(db, "signals", id.toString()));
        setSignals(prevSignals => prevSignals.filter(s => s.id !== id));
      } catch (error) {
        console.error("Error removing document: ", error);
        setDebugMsg("Грешка при изтриване на сигнал.");
      }
    }
  };

  const uniqueStores = [...new Set(signals.map(s => s.store))].sort();
  const uniqueDates = [...new Set(signals.map(s => new Date(s.placedAt).toLocaleDateString('bg-BG')))].sort((a, b) => new Date(b.split('.').reverse().join('-')).getTime() - new Date(a.split('.').reverse().join('-')).getTime());

  const filteredSignals = signals.filter(signal => {
    const storeMatch = filterStore ? signal.store === filterStore : true;
    const dateMatch = filterDate ? new Date(signal.placedAt).toLocaleDateString('bg-BG') === filterDate : true;
    return storeMatch && dateMatch;
  });

  return (
    <>
      <Header userName={userName} />
      {isProcessing ? (
        <PizzaLoader />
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

          {debugMsg && (
            <div className="bg-red-100 border-l-4 border-red-500 text-red-700 p-6 rounded-2xl mb-10 shadow-md">
              <div className="flex items-center mb-2">
                <AlertCircle className="w-6 h-6 mr-2" />
                <h4 className="font-bold text-lg">Диагностика на файла:</h4>
              </div>
              <p className="font-mono text-sm break-words">{debugMsg}</p>
            </div>
          )}

          {signals.length > 0 && (
            <div className="bg-white/20 backdrop-blur-3xl rounded-3xl p-8 border border-white/60 shadow-2xl">
              <div className="flex gap-4 mb-6">
                <select onChange={(e) => setFilterStore(e.target.value)} value={filterStore} className="flex-1 bg-white/50 border border-slate-300 rounded-xl px-4 py-2 font-semibold text-slate-700 shadow-sm">
                  <option value="">Всички обекти</option>
                  {uniqueStores.map(store => <option key={store} value={store}>{store}</option>)}
                </select>
                <select onChange={(e) => setFilterDate(e.target.value)} value={filterDate} className="flex-1 bg-white/50 border border-slate-300 rounded-xl px-4 py-2 font-semibold text-slate-700 shadow-sm">
                  <option value="">Всички дати</option>
                  {uniqueDates.map(date => <option key={date} value={date}>{date}</option>)}
                </select>
              </div>

              <h2 className="text-3xl font-extrabold text-slate-800 mb-6 drop-shadow-sm">Закъснели поръчки ({filteredSignals.length})</h2>
              {filteredSignals.map((order) => (
                <div 
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className="bg-white/50 odd:bg-white/30 hover:bg-white/70 transition-all cursor-pointer rounded-2xl p-5 mb-3 flex justify-between items-center shadow-sm border border-white/40"
                >
                  <span className="text-base font-semibold text-slate-700 w-1/3">Обект: {order.store} | {new Date(order.placedAt).toLocaleDateString('bg-BG')}</span>
                  <span className="text-lg text-slate-900 font-extrabold w-1/3 text-center">Поръчка #{order.id}</span>
                  <div className="w-1/3 flex justify-end items-center">
                    <span className="bg-red-500 text-white px-5 py-2 rounded-full font-extrabold shadow-lg mr-4">{order.delay} мин</span>
                    <button onClick={(e) => { e.stopPropagation(); deleteSignal(order.id); }} className="text-slate-300 hover:text-red-500 transition-colors p-2">
                      <Trash size={20} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {selectedOrder && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} />}
    </>
  );
}