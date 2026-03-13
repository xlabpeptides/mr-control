import { X, ShoppingCart, Bike, CheckCircle } from "lucide-react";

export default function OrderDetailModal({ order, onClose }: { order: any, onClose: () => void }) {
  if (!order) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
      <div className="bg-white rounded-[2rem] p-8 max-w-lg w-full relative shadow-2xl border border-slate-200">
        <button onClick={onClose} className="absolute top-6 right-6 text-slate-400 hover:text-slate-800 transition-colors">
          <X size={28} />
        </button>
        
        <h3 className="text-2xl font-extrabold text-slate-900 mb-1">
          Поръчка #{order.id.split('-')[0]}...
        </h3>
        <p className="text-slate-600 font-medium mb-8">Обект: <span className="text-slate-900 font-bold">{order.store}</span></p>

        <div className="space-y-4 mb-8">
          <div className="flex items-center bg-blue-50 p-4 rounded-xl border border-blue-100">
            <ShoppingCart className="text-blue-500 mr-4 shrink-0" size={24} />
            <div>
              <p className="text-sm font-bold text-slate-900">Поръчана</p>
              <p className="text-sm text-slate-600 font-medium">{order.placedAt}</p>
            </div>
          </div>
          
          <div className="flex items-center bg-orange-50 p-4 rounded-xl border border-orange-100">
            <Bike className="text-orange-500 mr-4 shrink-0" size={24} />
            <div>
              <p className="text-sm font-bold text-slate-900">Взета от обект</p>
              <p className="text-sm text-slate-600 font-medium">{order.pickedUpAt}</p>
            </div>
          </div>

          <div className="flex items-center bg-green-50 p-4 rounded-xl border border-green-100">
            <CheckCircle className="text-green-500 mr-4 shrink-0" size={24} />
            <div>
              <p className="text-sm font-bold text-slate-900">Доставена</p>
              <p className="text-sm text-slate-600 font-medium">{order.deliveredAt}</p>
            </div>
          </div>
        </div>

        <div className="flex justify-between items-center text-sm font-medium text-slate-600 mb-6 bg-slate-50 p-4 rounded-xl">
          <p>Клиент: <span className="font-bold text-slate-900">{order.customer}</span></p>
          <p>Шофьор: <span className="font-bold text-slate-900">{order.driver}</span></p>
        </div>

        <div className="w-full bg-red-500 text-white text-center py-4 rounded-xl font-black text-xl shadow-lg shadow-red-500/30">
          Закъснение: {order.delay} мин
        </div>
      </div>
    </div>
  );
}