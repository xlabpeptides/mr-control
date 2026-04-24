'use client';

import React from 'react';
import { X, Printer, User, Users, ShieldAlert, BadgePercent, Calendar, Building, ListChecks, Hash, AlertTriangle, CheckCircle, Tag } from 'lucide-react';

const DetailRow = ({ icon, label, value, className = '' }: { icon: React.ReactNode, label: string, value: string, className?: string }) => (
    <div className={`flex items-start gap-4 p-4 rounded-xl bg-white/10 ${className}`}>
        <div className="text-blue-500 mt-1">{icon}</div>
        <div>
            <p className="text-xs text-slate-500 font-semibold uppercase tracking-wider">{label}</p>
            <p className="text-md text-slate-800 font-bold">{value}</p>
        </div>
    </div>
);

const DeviationItem = ({ deviation }: { deviation: any }) => {
    const isPenalty = deviation.penalty > 0;
    return (
        <div className={`p-4 rounded-xl border ${isPenalty ? 'bg-red-500/10 border-red-500/20' : 'bg-green-500/5 border-green-500/10'}`}>
            <div className="flex justify-between items-start">
                <div>
                    <div className="flex items-center gap-2">
                        {isPenalty ? <AlertTriangle className="text-red-500" size={18} /> : <CheckCircle className="text-green-600" size={18} />}
                        <p className="font-bold text-slate-800">{deviation.name}</p>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 ml-7">{deviation.description}</p>
                </div>
                {isPenalty && (
                    <div className="text-right flex-shrink-0 ml-4">
                        <p className="font-black text-2xl text-red-600">-{deviation.penalty}</p>
                         <p className="text-xs font-semibold text-red-400 -mt-1">точки</p>
                    </div>
                )}
            </div>
             <div className="flex items-center gap-4 mt-3 ml-7">
                 <div className="flex items-center gap-1.5 text-xs text-slate-500 font-medium">
                    <Tag size={12}/>
                    <span>{deviation.category}</span>
                </div>
                 <div className="flex items-center gap-1.5 text-xs text-slate-500 font-medium">
                    <ListChecks size={12}/>
                    <span>{deviation.station}</span>
                </div>
            </div>
        </div>
    );
};

const AuditDetailModal = ({ audit, onClose }: { audit: any, onClose: () => void }) => {

  const handlePrint = () => {
      // Placeholder for future PDF generation logic
      alert('PDF генерирането ще бъде добавено скоро!');
  };

  if (!audit) return null;

  const allDeviations = Object.values(audit.deviations || {}).flat();
  const penaltyDeviations = allDeviations.filter((d: any) => d.penalty > 0);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex justify-center items-center p-4 animate-in fade-in duration-300">
      <div className="bg-slate-100/80 backdrop-blur-2xl border border-white/50 rounded-3xl shadow-2xl w-full max-w-4xl max-h-[90vh] relative flex flex-col">
        {/* Header */}
        <div className="flex justify-between items-center p-5 border-b border-white/40 sticky top-0 bg-slate-100/80 backdrop-blur-2xl rounded-t-3xl z-10">
            <div className="flex items-center gap-4">
                 <div className="p-3 bg-blue-500 rounded-full text-white">
                    <BadgePercent size={28}/>
                </div>
                <div>
                    <h2 className="text-2xl font-bold text-slate-800">Одит: {audit.id.substring(0, 8)}...</h2>
                    <p className="text-slate-600 font-medium">Детайлен преглед на проверката</p>
                </div>
            </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-white/50 transition-colors"><X className="text-slate-600" /></button>
        </div>

        {/* Content */}
        <div className="overflow-y-auto p-6 space-y-8">
            {/* Key Info Grid */}
             <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <DetailRow icon={<Calendar size={24}/>} label="Дата" value={new Date(audit.date).toLocaleDateString('bg-BG')} />
                <DetailRow icon={<Building size={24}/>} label="Обект" value={audit.store} />
                <DetailRow icon={<User size={24}/>} label="Одитор" value={audit.auditor} />
                <DetailRow icon={<BadgePercent size={24}/>} label="Резултат" value={`${audit.finalScore}%`} className="bg-blue-500/10" />
            </div>

            {/* Managers Info */}
            <div className="bg-white/20 backdrop-blur-lg rounded-2xl p-6 border border-white/30">
                <h3 className="font-bold text-slate-800 text-lg mb-4 flex items-center gap-2"><Users size={20}/>Присъстващи мениджъри</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <DetailRow icon={<User size={20}/>} label="Управител" value={audit.presentManagers.manager} />
                    <DetailRow icon={<User size={20}/>} label="ГГ/ЗГГ" value={audit.presentManagers.gg_zgg} />
                </div>
            </div>
            
            {/* Deviations List */}
            <div className="bg-white/20 backdrop-blur-lg rounded-2xl p-6 border border-white/30">
                <h3 className="font-bold text-slate-800 text-lg mb-4 flex items-center gap-2"><ShieldAlert size={20}/>Констатирани отклонения ({penaltyDeviations.length})</h3>
                {penaltyDeviations.length > 0 ? (
                     <div className="space-y-3">
                        {penaltyDeviations.map((dev: any, index: number) => <DeviationItem key={index} deviation={dev} />)}
                    </div>
                ) : (
                    <p className="text-center py-8 text-slate-500 font-medium">Няма регистрирани отклонения с наказание.</p>
                )}
            </div>

             {/* Penalty Status */}
            <div className="bg-white/20 backdrop-blur-lg rounded-2xl p-6 border border-white/30">
                <h3 className="font-bold text-slate-800 text-lg mb-4 flex items-center gap-2"><Hash size={20}/>Статус на санкция</h3>
                 <p className="text-slate-600">{audit.penaltyStatus || 'Няма информация за санкция.'}</p>
            </div>
        </div>

        {/* Footer with Action Button */}
        <div className="flex justify-end items-center p-5 border-t border-white/40 sticky bottom-0 bg-slate-100/80 backdrop-blur-2xl rounded-b-3xl">
            <button onClick={handlePrint} className="flex items-center gap-2 bg-slate-700 text-white px-5 py-3 rounded-xl font-bold shadow-lg hover:bg-slate-800 transition-all transform hover:scale-105">
                <Printer size={20}/>
                Генерирай PDF
            </button>
        </div>

      </div>
    </div>
  );
};

export default AuditDetailModal;
