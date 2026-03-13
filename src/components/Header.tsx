import { LogOut } from 'lucide-react';

interface HeaderProps {
  userName: string | null;
}

export default function Header({ userName }: HeaderProps) {
  return (
    <header className="flex justify-between items-center mb-10 bg-white/20 backdrop-blur-3xl border border-white/50 p-4 rounded-[2rem] shadow-lg">
      <img src="/LOGO dvucvetno mr.pizza.png" alt="Mr. Control Logo" className="h-12 w-auto object-contain drop-shadow-md" />
      <div className="flex items-center gap-6">
        <span className="text-slate-700">Здравей, {userName || 'Гост'} 👋</span>
        <button className="bg-blue-500 text-white rounded-full px-6 py-2 hover:bg-blue-600 transition-colors">
          Анализ
        </button>
        <button className="text-slate-600 hover:text-slate-800">
          <LogOut size={24} />
        </button>
      </div>
    </header>
  );
}
