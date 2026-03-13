'use client';
import { X, Clock, ShoppingCart, Bike, Home } from 'lucide-react';

interface OrderDetailModalProps {
  order: any;
  onClose: () => void;
}

export default function OrderDetailModal({ order, onClose }: OrderDetailModalProps) {
  if (!order) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="backdrop-blur-3xl bg-white/40 border border-white/60 p-8 rounded-[3rem] shadow-2xl max-w-lg w-full relative">
        <button onClick={onClose} className="absolute top-6 right-6 text-slate-600 hover:text-slate-900 transition-colors">
          <X size={28} />
        </button>

        <div className="mb-8">
          <h2 className="text-3xl font-bold text-slate-800">Поръчка #{order.id}</h2>
          <p className="text-slate-600">Обект: {order.store}</p>
        </div>

        <div className="space-y-6 mb-8">
          <div className="flex items-center gap-4">
            <div className="bg-blue-100 p-3 rounded-full"><ShoppingCart className="text-blue-500" /></div>
            <div>
              <p className="font-semibold text-slate-700">Поръчана</p>
              <p className="text-slate-500 text-sm">{order.placedAt}</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="bg-orange-100 p-3 rounded-full"><Bike className="text-orange-500" /></div>
            <div>
              <p className="font-semibold text-slate-700">Взета</p>
              <p className="text-slate-500 text-sm">{order.pickedUpAt}</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="bg-green-100 p-3 rounded-full"><Home className="text-green-500" /></div>
            <div>
              <p className="font-semibold text-slate-700">Доставена</p>
              <p className="text-slate-500 text-sm">{order.deliveredAt}</p>
            </div>
          </div>
        </div>

        <div className="border-t border-white/60 pt-6">
          <div className="flex justify-between items-center mb-4">
             <p className="text-slate-600">Клиент: <span className="font-semibold text-slate-700">{order.customer}</span></p>
             <p className="text-slate-600">Шофьор: <span className="font-semibold text-slate-700">{order.driver}</span></p>
          </div>
          <div className="bg-red-500 text-white text-center font-bold py-2 px-4 rounded-full text-lg">
            Закъснение: {order.delay} мин
          </div>
        </div>
      </div>
    </div>
  );
}
