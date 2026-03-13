"use client";
import React, { useState, useEffect, useRef } from "react";
import { auth, db } from "../lib/firebase";
import { doc, getDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import Papa from "papaparse";
import Header from "../components/Header";
import PizzaLoader from "../components/PizzaLoader";
import OrderDetailModal from "../components/OrderDetailModal";
import { UploadCloud } from "lucide-react";

const timeToMinutes = (t: string) => {
  if (!t || typeof t !== 'string' || !t.includes(':')) return 0;
  const [h, m] = t.split(':');
  return parseInt(h) * 60 + parseInt(m);
};

export default function Dashboard() {
  const [userName, setUserName] = useState<string | null>(null);
  const [signals, setSignals] = useState<any[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const userSnap = await getDoc(doc(db, "users", user.uid));
          if (userSnap.exists() && userSnap.data().name) {
            setUserName(userSnap.data().name);
          } else {
            setUserName(user.email);
          }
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
    console.log("1. File detected via button:", file?.name);
    if (!file) return;
    setIsProcessing(true);

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      complete: (results) => {
        console.log("2. PapaParse raw data:", results.data);
        try {
          const lateOrders = results.data.filter((row: any) => {
            const placed = timeToMinutes(row["Job Placed At Time"]);
            const delivered = timeToMinutes(row["Job Delivered At Time"]);
            if (placed === 0 || delivered === 0) return false;
            const delay = delivered - placed;
            row.delay = delay;
            return delay >= 66;
          }).map((row: any) => ({
            id: row["Job #"] || "N/A",
            customer: row["Customer Name"] || "N/A",
            store: row["Store"] || "N/A",
            driver: row["Driver"] || "N/A",
            placedAt: row["Job Placed At Time"] || "-",
            pickedUpAt: row["Job Picked Up At Time"] || "-",
            deliveredAt: row["Job Delivered At Time"] || "-",
            delay: row.delay
          }));

          console.log("3. Filtered Late Orders (>= 66 min):", lateOrders);
          setSignals(lateOrders);
        } catch (err) {
          console.error("Filtering error:", err);
        }
        setIsProcessing(false);
        e.target.value = ''; // Reset input so you can upload again
      },
      error: (error) => {
        console.error("PapaParse error:", error);
        setIsProcessing(false);
      }
    });
  };

  return (
    <>
      <Header userName={userName} />
      {isProcessing ? (
        <PizzaLoader />
      ) : (
        <div className="mt-10">
          <div 
            className="mb-10 p-10 border-2 border-dashed border-blue-400 rounded-3xl bg-white/30 backdrop-blur-xl flex flex-col items-center justify-center cursor-pointer hover:bg-white/40 transition-all shadow-lg"
            onClick={() => {
              console.log("0. Upload zone clicked!");
              fileInputRef.current?.click();
            }}
          >
            <UploadCloud className="w-16 h-16 text-blue-600 mb-4 drop-shadow-md" />
            <h3 className="text-2xl font-bold text-slate-800">Кликни за качване на CSV репорт</h3>
            <p className="text-slate-600 mt-2 font-medium">Системата ще филтрира закъснения над 66 минути</p>
            <input 
              type="file" 
              accept=".csv" 
              ref={fileInputRef} 
              onChange={handleFileUpload} 
              className="hidden" 
            />
          </div>

          {signals.length > 0 && (
            <div className="bg-white/20 backdrop-blur-3xl rounded-3xl p-8 border border-white/60 shadow-2xl">
              <h2 className="text-3xl font-extrabold text-slate-800 mb-6 drop-shadow-sm">Закъснели поръчки ({signals.length})</h2>
              {signals.map((order, idx) => (
                <div 
                  key={idx} 
                  onClick={() => setSelectedOrder(order)}
                  className="bg-white/50 odd:bg-white/30 hover:bg-white/70 transition-all cursor-pointer rounded-2xl p-5 mb-3 flex justify-between items-center shadow-sm border border-white/40"
                >
                  <span className="text-lg font-bold text-slate-700 w-1/3">Обект: {order.store}</span>
                  <span className="text-lg text-slate-600 font-semibold w-1/3 text-center">Поръчка #{order.id}</span>
                  <div className="w-1/3 flex justify-end">
                    <span className="bg-red-500 text-white px-5 py-2 rounded-full font-extrabold shadow-lg">{order.delay} мин</span>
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