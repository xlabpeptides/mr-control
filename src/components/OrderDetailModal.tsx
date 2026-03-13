import { X, ShoppingCart, Bike, CheckCircle, Clock, Trash2 } from "lucide-react";

export default function OrderDetailModal({ order, onClose, onDelete, isAdmin }: { order: any, onClose: () => void, onDelete?: (id: string) => void, isAdmin?: boolean }) {
  if (!order) return null;

  const calculateDiff = (startStr: string, endStr: string) => {
    if (!startStr || !endStr || startStr === "-" || endStr === "-") return 0;
    const start = new Date(startStr).getTime();
    const end = new Date(endStr).getTime();
    if (isNaN(start) || isNaN(end)) return 0;
    const diff = Math.floor((end - start) / 60000);
    return diff > 0 ? diff : 0;
  };

  const prepTime = calculateDiff(order.placedAt, order.pickedUpAt);
  const deliveryTime = calculateDiff(order.pickedUpAt, order.deliveredAt);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
      <div className="bg-white rounded-[2rem] p-8 max-w-lg w-full relative shadow-2xl border border-slate-200">
        <button onClick={onClose} className="absolute top-6 right-6 text-slate-400 hover:text-slate-800 transition-colors">
          <X size={28} />
        </button>
        
        <h3 className="text-2xl font-extrabold text-slate-900 mb-1">
          Поръчка #{order.id}
        </h3>
        <p className="text-slate-600 font-medium mb-8">Обект: <span className="text-slate-900 font-bold">{order.store}</span></p>

        <div className="space-y-0 mb-8">
          <div className="flex items-center bg-blue-50 p-4 rounded-xl border border-blue-100 relative z-10">
            <ShoppingCart className="text-blue-500 mr-4 shrink-0" size={24} />
            <div>
              <p className="text-sm font-bold text-slate-900">Поръчана</p>
              <p className="text-sm text-slate-600 font-medium">{order.placedAt}</p>
            </div>
          </div>
          
          <div className="ml-8 my-2 flex items-center gap-2 text-slate-500 font-bold text-sm bg-slate-50 border border-slate-100 w-fit px-4 py-1.5 rounded-lg shadow-sm">
            <Clock size={16} className="text-blue-500" /> Подготовка: <span className="text-blue-600">{prepTime} мин</span>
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

        <div className="flex justify-between items-center text-sm font-medium text-slate-600 mb-6 bg-slate-50 p-4 rounded-xl border border-slate-100">
          <p>Клиент: <span className="font-bold text-slate-900">{order.customer}</span></p>
          <p>Шофьор: <span className="font-bold text-slate-900">{order.driver}</span></p>
        </div>

        <div className="w-full bg-red-500 text-white text-center py-4 rounded-xl font-black text-xl shadow-lg shadow-red-500/30 flex justify-center items-center gap-2">
          <Clock size={24} /> Общо закъснение: {order.delay} мин
        </div>

        {isAdmin && onDelete && (
          <button 
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onDelete(order.id);
            }} 
            className="mt-6 w-full flex justify-center items-center gap-2 py-4 rounded-xl font-black text-red-600 bg-red-100 hover:bg-red-200 transition-all border border-red-200 shadow-sm relative z-50"
          >
            <Trash2 size={20} /> ИЗТРИЙ ТОЗИ СИГНАЛ
          </button>
        )}
      </div>
    </div>
  );
}
