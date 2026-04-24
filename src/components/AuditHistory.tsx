'use client';

import React, { useState, useEffect } from 'react';
import { db } from '@/lib/firebase';
import { collection, getDocs, orderBy, query } from 'firebase/firestore';
import { FilePlus, Loader2 } from 'lucide-react';
import AuditDetailModal from './AuditDetailModal';

const AuditHistory = ({ setActiveModule }: { setActiveModule: (module: string) => void }) => {
  const [audits, setAudits] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedAudit, setSelectedAudit] = useState<any | null>(null);

  useEffect(() => {
    const fetchAudits = async () => {
      try {
        const q = query(collection(db, 'controlling_audits'), orderBy('date', 'desc'));
        const querySnapshot = await getDocs(q);
        const auditsData = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        setAudits(auditsData);
      } catch (error) {
        console.error("Error fetching audits: ", error);
      }
      setLoading(false);
    };

    fetchAudits();
  }, []);

  const getAuditTypeLabel = (type: string) => {
    const types: { [key: string]: string } = {
      morning: 'Сутрешна',
      evening: 'Вечерна',
      full: 'Пълна',
    };
    return types[type] || type;
  };

  return (
    <>
      <div className="max-w-7xl mx-auto">
        <div className="flex justify-between items-center mb-8">
          <h1 className="text-4xl font-bold text-slate-800">История на одитите</h1>
          <button 
            onClick={() => setActiveModule('newAudit')}
            className="flex items-center gap-2 bg-blue-600 text-white px-5 py-3 rounded-xl font-bold shadow-lg hover:bg-blue-700 transition-all transform hover:scale-105">
            <FilePlus size={20} />
            Нова проверка
          </button>
        </div>

        <div className="bg-white/30 backdrop-blur-2xl border border-white/40 shadow-2xl rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            {loading ? (
              <div className="flex justify-center items-center h-96">
                <Loader2 className="animate-spin text-slate-500" size={48} />
              </div>
            ) : (
              <table className="w-full text-sm text-left text-slate-700">
                <thead className="text-xs text-slate-500 uppercase bg-white/20 border-b border-white/30">
                  <tr>
                    <th scope="col" className="px-6 py-4">ID</th>
                    <th scope="col" className="px-6 py-4">Дата</th>
                    <th scope="col" className="px-6 py-4">Обект</th>
                    <th scope="col" className="px-6 py-4">Тип</th>
                    <th scope="col" className="px-6 py-4">Одитор</th>
                    <th scope="col" className="px-6 py-4 text-right">Резултат</th>
                  </tr>
                </thead>
                <tbody>
                  {audits.map((audit: any) => (
                    <tr 
                      key={audit.id} 
                      onClick={() => setSelectedAudit(audit)}
                      className="bg-white/10 hover:bg-white/40 transition-colors duration-200 cursor-pointer border-b border-white/20 last:border-none">
                      <td className="px-6 py-4 font-mono text-xs font-bold">{audit.id.substring(0, 8)}...</td>
                      <td className="px-6 py-4">{new Date(audit.date).toLocaleDateString('bg-BG')}</td>
                      <td className="px-6 py-4 font-semibold text-slate-800">{audit.store}</td>
                      <td className="px-6 py-4">
                        <span className={`px-3 py-1 text-xs font-bold rounded-full ${audit.auditType === 'full' ? 'bg-indigo-200 text-indigo-800' : 'bg-amber-200 text-amber-800'}`}>
                          {getAuditTypeLabel(audit.auditType)}
                        </span>
                      </td>
                      <td className="px-6 py-4">{audit.auditor}</td>
                      <td className="px-6 py-4 text-right font-bold text-xl text-slate-800">{audit.finalScore}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
      {selectedAudit && <AuditDetailModal audit={selectedAudit} onClose={() => setSelectedAudit(null)} />} 
    </>
  );
};

export default AuditHistory;
