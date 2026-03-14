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
  
  const mobileNavLinks = (
    <>
      <Link href="/" className="text-xl font-bold text-slate-800">
        Начало
      </Link>
      {canViewAnalytics && (
        <Link href="/analysis" className="text-xl font-bold text-slate-800">
            Анализ
        </Link>
      )}
      {canViewAccounting && (
        <Link href="/accounting" className="text-xl font-bold text-slate-800">
            Счетоводство
        </Link>
      )}
      {canViewAdmin && (
        <Link href="/admin" className="text-xl font-bold text-slate-800">
          Админ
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
        <div className="fixed inset-x-0 top-16 z-[9999] max-w-sm mx-auto bg-white shadow-2xl rounded-2xl p-6 border border-slate-100 animate-in slide-in-from-top-4 duration-300">
          <nav className="flex flex-col gap-4">
            {mobileNavLinks}
            <div className="border-t border-slate-200 pt-4 mt-4">
                 <button onClick={handleLogout} className="text-xl font-bold text-slate-800 flex items-center gap-2">
                    <LogOut size={22} />
                    <span>Изход</span>
                </button>
            </div>
          </nav>
        </div>
      )}
    </>
  );
}
