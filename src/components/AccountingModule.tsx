'use client';

import { BookOpen } from 'lucide-react';

export default function AccountingModule() {
  return (
    <div className="bg-white/20 backdrop-blur-xl border border-white/50 shadow-2xl rounded-3xl p-8 w-full text-center">
        <BookOpen size={60} className="mx-auto text-slate-700 mb-4" />
        <h1 className="text-4xl font-bold text-slate-800 mb-4">Счетоводство</h1>
        <p className="text-slate-600">Модулът е в процес на разработка. Очаквайте скоро!</p>
    </div>
  );
}
