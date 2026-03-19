'use client';
import { LogOut, Shield, BarChart2, Calculator, Menu, X, Home } from 'lucide-react';
import Link from 'next/link';
import { auth, db } from '../lib/firebase';
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { useEffect, useState } from 'react';

interface HeaderProps {
  userName: string | null;
}

type UserProfile = {
  role: string | null;
  departments: string[] | null;
};

export default function Header({ userName }: HeaderProps) {
  const [userProfile, setUserProfile] = useState<UserProfile>({ role: null, departments: [] });
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        const userRef = doc(db, "users", user.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          const data = userSnap.data();
          setUserProfile({
            role: data.role,
            departments: Array.isArray(data.departments) ? data.departments : (data.department ? [data.department] : []),
          });
        }
      } else {
        setUserProfile({ role: null, departments: [] });
      }
    });
    return () => unsubscribe();
  }, []);

  const canViewAdmin = userProfile.role === 'Администратор' || auth.currentUser?.email === "e.georgiev@mrpizza.bg";
  const canViewAnalytics = userProfile.role === 'Администратор' || (userProfile.departments || []).includes('Доставки');
  const canViewAccounting = userProfile.role === 'Администратор' || (userProfile.departments || []).includes('Счетоводство');

  const handleLogout = async () => {
    await auth.signOut();
    window.location.href = '/login';
  };

  const navLinks = (
    <>
      <Link href="/" className="flex items-center gap-2 text-slate-700 hover:text-blue-600 font-bold transition-all">
        <Home size={18} /><span>Начало</span>
      </Link>
      {canViewAnalytics && (
        <Link href="/analysis" className="flex items-center gap-2 text-slate-700 hover:text-blue-600 font-bold transition-all">
            <BarChart2 size={18} />
            <span>Анализ</span>
        </Link>
      )}
      {canViewAccounting && (
        <Link href="/accounting" className="flex items-center gap-2 text-slate-700 hover:text-blue-600 font-bold transition-all">
            <Calculator size={18} />
            <span>Счетоводство</span>
        </Link>
      )}
      {canViewAdmin && (
        <Link href="/admin" className="flex items-center gap-2 text-slate-700 hover:text-blue-600 font-bold transition-all">
          <Shield size={18} />
          <span>Админ</span>
        </Link>
      )}
    </>
  );
  
  return (
    <>
      <header className="relative flex justify-between items-center mb-10 bg-white/20 backdrop-blur-3xl border border-white/50 p-4 rounded-[2rem] shadow-lg">
        <Link href="/">
          <img src="/LOGO dvucvetno mr.pizza.png" alt="Mr. Control Logo" className="h-12 w-auto object-contain drop-shadow-md cursor-pointer" />
        </Link>

        {/* Desktop Menu */}
        <div className="hidden md:flex items-center gap-6">
          <span className="text-slate-700 font-medium">Здравей, {userName || 'Гост'} 👋</span>
          <div className="flex items-center gap-4 bg-white/40 border border-white/60 rounded-full px-4 py-2 shadow-inner">
            {navLinks}
          </div>
          <button onClick={handleLogout} className="text-slate-600 hover:text-slate-800 p-2.5 rounded-full hover:bg-white/40 transition-all">
            <LogOut size={22} />
          </button>
        </div>

        {/* Mobile Menu Button */}
        <div className="md:hidden">
          <button onClick={() => setIsMenuOpen(!isMenuOpen)} className="text-slate-700 p-2.5 rounded-full hover:bg-white/40 transition-all">
            {isMenuOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
      </header>

      {isMenuOpen && (
        <div className="absolute top-24 left-4 right-4 z-[9999] bg-slate-100/60 backdrop-blur-3xl shadow-[0_30px_60px_-15px_rgba(0,0,0,0.3)] rounded-[2.5rem] p-4 border border-white/60 flex flex-col gap-3 animate-in slide-in-from-top-4 duration-300">
          <Link href="/" onClick={() => setIsMenuOpen(false)} className="block w-full text-center px-6 py-4 rounded-full bg-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_rgba(0,0,0,0.04)] text-slate-700 font-bold text-[17px] hover:bg-white/80 hover:shadow-[0_8px_20px_rgba(0,0,0,0.08)] hover:text-blue-700 active:scale-[0.97] transition-all">Начало</Link>
          {canViewAnalytics && (
            <Link href="/analysis" onClick={() => setIsMenuOpen(false)} className="block w-full text-center px-6 py-4 rounded-full bg-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_rgba(0,0,0,0.04)] text-slate-700 font-bold text-[17px] hover:bg-white/80 hover:shadow-[0_8px_20px_rgba(0,0,0,0.08)] hover:text-blue-700 active:scale-[0.97] transition-all">Анализ</Link>
          )}
          {canViewAccounting && (
            <Link href="/accounting" onClick={() => setIsMenuOpen(false)} className="block w-full text-center px-6 py-4 rounded-full bg-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_rgba(0,0,0,0.04)] text-slate-700 font-bold text-[17px] hover:bg-white/80 hover:shadow-[0_8px_20px_rgba(0,0,0,0.08)] hover:text-blue-700 active:scale-[0.97] transition-all">Счетоводство</Link>
          )}
          {canViewAdmin && (
            <Link href="/admin" onClick={() => setIsMenuOpen(false)} className="block w-full text-center px-6 py-4 rounded-full bg-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_rgba(0,0,0,0.04)] text-slate-700 font-bold text-[17px] hover:bg-white/80 hover:shadow-[0_8px_20px_rgba(0,0,0,0.08)] hover:text-blue-700 active:scale-[0.97] transition-all">Админ</Link>
          )}
          <button onClick={handleLogout} className="block w-full text-center px-6 py-4 rounded-full bg-red-50/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_rgba(0,0,0,0.04)] text-red-600 font-bold text-[17px] hover:bg-red-100 hover:shadow-[0_8px_20px_rgba(220,38,38,0.12)] active:scale-[0.97] transition-all mt-2">
            Изход
          </button>
        </div>
      )}
    </>
  );
}
