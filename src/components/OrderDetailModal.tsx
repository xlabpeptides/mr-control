"use client";
import React from "react";
import { X, ShoppingCart, Bike, CheckCircle, Clock, Trash2, Copy } from "lucide-react";
import { Signal } from "../lib/types";

export default function OrderDetailModal({ order, onClose, onDelete, isAdmin }: { order: Signal, onClose: () => void, onDelete?: (id: string) => void, isAdmin?: boolean }) {
  if (!order) return null;

  const calculateDiff = (startStr: string, endStr: string) => {
    if (!startStr || !endStr || startStr === "-" || endStr === "-") return 0;
    const start = new Date(startStr.replace(/-/g, '/').replace('T', ' ')).getTime();
    const end = new Date(endStr.replace(/-/g, '/').replace('T', ' ')).getTime();
    if (isNaN(start) || isNaN(end)) return 0;
    const diff = Math.floor((end - start) / 60000);
    return diff > 0 ? diff : 0;
  };

  // ЖЕЛЯЗНА ЛОГИКА: Смята само часовете от кутийките, без да се интересува от дати
  const calculateTimeOnlyDiff = (startStr: string, endStr: string) => {
    if (!startStr || !endStr || startStr === "-" || endStr === "-" || startStr === "?" || endStr === "?") return "?";
    try {
      const sTime = startStr.includes(' ') ? startStr.split(' ')[1] : startStr;
      const eTime = endStr.includes(' ') ? endStr.split(' ')[1] : endStr;

      const [sH, sM, sS] = sTime.split(':').map(Number);
      const [eH, eM, eS] = eTime.split(':').map(Number);

      if (isNaN(sH) || isNaN(eH)) return "?";

      let sTotal = sH * 60 + sM + (sS ? sS / 60 : 0);
      let eTotal = eH * 60 + eM + (eS ? eS / 60 : 0);

      if (eTotal < sTotal) eTotal += 24 * 60; // Ако минава полунощ

      return Math.round(eTotal - sTotal);
    } catch(e) {
      return "?";
    }
  };

  const prepTime = calculateDiff(order.placedAt, order.pickedUpAt);
  const deliveryTime = calculateDiff(order.pickedUpAt, order.deliveredAt);

  // Изчисляване на минутите директно тук за 100% сигурност
  const actualPrepDuration = calculateTimeOnlyDiff(order.prepStart, order.prepEnd);
  const actualWaitDuration = calculateTimeOnlyDiff(order.prepEnd, order.courierTake);

  const driverType = order.glovoOrderId ? "куриер на Glovo" : `наш доставчик (${order.driver})`;
  
  const kitchenText = (order.prepStart && order.prepStart !== "-") 
    ? ` Готвенето е започнало в ${order.prepStart.split(' ')[1] || order.prepStart}, приключило е за ${actualPrepDuration} минути и поръчката е чакала куриер ${actualWaitDuration} минути, преди да бъде взета в ${order.courierTake?.split(' ')[1] || order.courierTake || 'неизвестно'}.` 
    : "";
  
  const reportText = `Поръчка #${order.id} е направена през ${order.platform || 'САЙТ/КОЛ ЦЕНТЪР'} и е заплатена ${order.paymentMethod || '[в брой / с карта]'}, като доставката е извършена от ${driverType} в рамките на общо ${order.delay} минути. Стойността на поръчката е ${order.orderValue ? order.orderValue.toFixed(2) : "0.00"} €.${kitchenText}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      alert("Текстът е копиран!");
    } catch (err) {
      const textArea = document.createElement("textarea");
      textArea.value = reportText;
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand('copy');
        alert("Текстът е копиран (резервен метод)!");
      } catch (e) {
        alert("Грешка! Моля, маркирайте и копирайте ръчно.");
      }
      document.body.removeChild(textArea);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
      <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh] relative z-[101]">
        <div className="p-6 overflow-y-auto">
          <button onClick={onClose} className="absolute top-6 right-6 text-slate-400 hover:text-slate-800 transition-colors">
            <X size={28} />
          </button>
          
          <h3 className="text-2xl font-extrabold text-slate-900 mb-1">
            Поръчка #{order.id}
          </h3>
          
          <div className="flex justify-between items-start mb-6">
            <div>
              <p className="text-slate-600 font-medium mb-1">Обект: <span className="text-slate-900 font-bold">{order.store}</span></p>
              <div className="flex items-center gap-2 mt-2">
                <span className="text-sm font-bold text-slate-500">Канал:</span>
                <span className="text-xs font-black uppercase tracking-wider bg-purple-100 text-purple-700 px-3 py-1 rounded-lg border border-purple-200">{order.platform || "САЙТ/КОЛ ЦЕНТЪР"}</span>
              </div>
            </div>
            <div className="text-right bg-green-50 px-4 py-2 rounded-xl border border-green-100">
              <p className="text-xs font-bold text-green-600 uppercase">Стойност</p>
              <p className="text-xl font-black text-green-700">{order.orderValue ? order.orderValue.toFixed(2) : "0.00"} €</p>
            </div>
          </div>
          
          <div className="space-y-0 mb-8">
            <div className="flex items-center bg-blue-50 p-4 rounded-xl border border-blue-100 relative z-10">
              <ShoppingCart className="text-blue-500 mr-4 shrink-0" size={24} />
              <div>
                <p className="text-sm font-bold text-slate-900">Поръчана</p>
                <p className="text-sm text-slate-600 font-medium">{order.placedAt}</p>
              </div>
            </div>

            {/* ХРОНОЛОГИЯ КУХНЯ - Вече е тук, подредена хронологично */}
            {order.prepStart && order.prepStart !== "-" && (
              <div className="ml-4 md:ml-10 my-3 bg-orange-50/80 p-4 rounded-xl border border-orange-200 flex flex-col gap-3 shadow-inner relative z-10 border-l-4 border-l-orange-400">
                <p className="text-xs font-black text-orange-800 uppercase tracking-wider mb-1">Хронология от Кухнята (Syrve)</p>
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2 w-full">
                  <div className="bg-white px-3 py-2 rounded-lg shadow-sm border border-orange-100 flex-1 w-full text-center">
                    <span className="text-orange-500 block text-[10px] uppercase font-bold">Приета</span> 
                    <span className="font-bold text-slate-800 block text-xs mt-0.5">{order.prepStart.split(' ')[1] || order.prepStart}</span>
                  </div>
                  <div className="flex items-center justify-center text-[10px] font-black text-orange-600 bg-orange-100 px-2 py-1 rounded-full whitespace-nowrap">
                    {actualPrepDuration} мин ➔
                  </div>
                  <div className="bg-white px-3 py-2 rounded-lg shadow-sm border border-orange-100 flex-1 w-full text-center">
                    <span className="text-orange-500 block text-[10px] uppercase font-bold">Сготвена</span> 
                    <span className="font-bold text-slate-800 block text-xs mt-0.5">{order.prepEnd?.split(' ')[1] || order.prepEnd}</span>
                  </div>
                  <div className="flex items-center justify-center text-[10px] font-black text-red-600 bg-red-100 px-2 py-1 rounded-full whitespace-nowrap">
                    {actualWaitDuration} мин ➔
                  </div>
                  <div className="bg-white px-3 py-2 rounded-lg shadow-sm border border-orange-100 flex-1 w-full text-center">
                    <span className="text-orange-500 block text-[10px] uppercase font-bold">Изпратена</span> 
                    <span className="font-bold text-slate-800 block text-xs mt-0.5">{order.courierTake?.split(' ')[1] || order.courierTake}</span>
                  </div>
                </div>
              </div>
            )}

            <div className="ml-8 my-2 flex items-center gap-2 text-slate-500 font-bold text-sm bg-slate-50 border border-slate-100 w-fit px-4 py-1.5 rounded-lg shadow-sm">
              <Clock size={16} className="text-blue-500" /> Общо време до взимане: <span className="text-blue-600">{prepTime} мин</span>
            </div>
            
            <div className="flex items-center bg-orange-50 p-4 rounded-xl border border-orange-100 relative z-10">
              <Bike className="text-orange-500 mr-4 shrink-0" size={24} />
              <div>
                <p className="text-sm font-bold text-slate-900">Взета от обект</p>
                <p className="text-sm text-slate-600 font-medium">{order.pickedUpAt}</p>
              </div>
            </div>
            
            <div className="ml-8 my-2 flex items-center gap-2 text-slate-500 font-bold text-sm bg-slate-50 border border-slate-100 w-fit px-4 py-1.5 rounded-lg shadow-sm">
              <Clock size={16} className="text-orange-500" /> Път до клиент: <span className="text-orange-600">{deliveryTime} мин</span>
            </div>
            
            <div className="flex items-center bg-green-50 p-4 rounded-xl border border-green-100 relative z-10">
              <CheckCircle className="text-green-500 mr-4 shrink-0" size={24} />
              <div>
                <p className="text-sm font-bold text-slate-900">Доставена</p>
                <p className="text-sm text-slate-600 font-medium">{order.deliveredAt}</p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-sm font-medium text-slate-600 mb-6 bg-slate-50 p-4 rounded-xl border border-slate-100 gap-4">
            <div className="flex flex-col">
              <p>Клиент: <span className="font-bold text-slate-900">{order.customer}</span></p>
              {order.clientPhone && order.clientPhone !== "undefined" && order.clientPhone.trim() !== "" && (
                <p className="text-blue-600 font-bold mt-1">📞 {order.clientPhone}</p>
              )}
              {order.distance && order.distance !== "undefined" && order.distance.toString().trim() !== "" && (
                <p className="text-xs text-slate-500 mt-1">🛣️ Разстояние: {order.distance} км</p>
              )}
            </div>
            <div className="flex flex-col text-left sm:text-right w-full sm:w-auto mt-2 sm:mt-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200">
              <p>Шофьор: <span className="font-bold text-slate-900">{order.driver}</span></p>
              {order.driverPhone && order.driverPhone !== "undefined" && order.driverPhone.trim() !== "" && (
                <p className="text-blue-600 font-bold mt-1">📱 {order.driverPhone}</p>
              )}
              {order.glovoOrderId && (
                <div className="mt-2 text-[10px] font-bold text-orange-600 bg-orange-100 px-3 py-1 rounded-md border border-orange-200 inline-block w-fit sm:self-end shadow-sm uppercase tracking-wider">
                  Glovo #{order.glovoOrderId}
                </div>
              )}
            </div>
          </div>

          <div className="w-full bg-red-500 text-white text-center py-4 rounded-xl font-black text-xl shadow-lg shadow-red-500/30 flex justify-center items-center gap-2">
            <Clock size={24} /> Общо закъснение: {order.delay} мин
          </div>

          <div className="mt-8 mb-6 bg-blue-50 border border-blue-200 rounded-xl p-4 relative">
            <p className="text-xs font-black text-blue-700 uppercase mb-2">Готов текст за портала:</p>
            <p className="text-sm text-slate-700 font-medium pr-10 italic">{reportText}</p>
            <button onClick={handleCopy} className="absolute top-4 right-4 text-blue-600 hover:bg-blue-200 p-2 rounded-lg bg-white shadow-sm" title="Копирай">
              <Copy size={20} />
            </button>
          </div>

          {isAdmin && onDelete && (
            <button 
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if(order.id) {
                  onDelete(order.id);
                }
              }} 
              className="mt-6 w-full flex justify-center items-center gap-2 py-4 rounded-xl font-black text-red-600 bg-red-100 hover:bg-red-200 transition-all border border-red-200 shadow-sm relative z-50"
            >
              <Trash2 size={20} /> ИЗТРИЙ ТОЗИ СИГНАЛ
            </button>
          )}
        </div>
      </div>
    </div>
  );
}