'use client';
import { LogOut, Shield, Home, Menu, X, Briefcase, Truck, Book } from 'lucide-react';
import Link from 'next/link';
import { auth, db } from '@/lib/firebase';
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { useEffect, useState, useCallback } from 'react';

interface HeaderProps {
  activeModule: string | null;
  setActiveModule: (module: string | null) => void;
  userRole: string | null;
  userDepartments: string[];
}

const mainModules = {
    Контролинг: { icon: <Briefcase size={18} />, name: 'Контролинг' },
    Доставки: { icon: <Truck size={18} />, name: 'Доставки' },
    Счетоводство: { icon: <Book size={18} />, name: 'Счетоводство' },
};

export default function Header({ activeModule, setActiveModule, userRole, userDepartments }: HeaderProps) {
  const [userName, setUserName] = useState<string | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser) {
        const userRef = doc(db, "users", currentUser.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          setUserName(userSnap.data().name);
        } else {
          setUserName(currentUser.displayName || 'Гост');
        }
      } else {
        setUserName(null);
      }
    });
    return () => unsubscribe();
  }, []);

  const handleLogout = async () => {
    await auth.signOut();
    window.location.href = '/login';
  };
  
  const handleLogoClick = useCallback(() => {
    setActiveModule(null);
    setIsMenuOpen(false);
  }, [setActiveModule]);

  const handleModuleClick = (moduleName: string) => {
      setActiveModule(moduleName);
      setIsMenuOpen(false);
  }

  const renderNavLinks = (isMobile: boolean = false) => {
    const isAdmin = userRole === 'Администратор';
    const availableDept = userDepartments || [];

    const baseClass = "flex items-center gap-3 text-slate-700 hover:text-blue-600 font-bold transition-all duration-200";
    const mobileClass = isMobile ? 'w-full p-4 bg-white/40 rounded-2xl' : 'px-4 py-2 rounded-xl hover:bg-white/20';
    const activeClass = !isMobile ? 'text-blue-600 bg-white/40 shadow-inner' : 'bg-blue-100/80';
    
    return Object.entries(mainModules).map(([name, { icon }]) => {
        const isAvailable = isAdmin || availableDept.includes(name);
        if (!isAvailable) return null;

        return (
            <button key={name} onClick={() => handleModuleClick(name)} className={`${baseClass} ${mobileClass} ${activeModule === name ? activeClass : ''}`}>
               {icon} <span>{name}</span>
            </button>
        )
    }).filter(Boolean);
  };

  return (
    <header className="fixed top-4 left-0 right-0 z-50 mx-auto w-[95%] max-w-7xl flex justify-between items-center p-3 bg-white/10 backdrop-blur-xl border border-white/30 rounded-2xl shadow-lg">
       <img src="/LOGO dvucvetno mr.pizza.png" alt="Mr. Control Logo" className="h-10 w-auto object-contain drop-shadow-md cursor-pointer" onClick={handleLogoClick} />

      <div className="hidden md:flex items-center gap-4">
         <div className="flex items-center gap-1 p-1 bg-black/5 rounded-xl">
            {renderNavLinks()}
        </div>
        
        <div className="h-8 w-px bg-white/30"></div>

        {userName && <span className="text-slate-800 font-semibold text-sm">Здравейте, {userName}</span>}
        
        {userRole === 'Администратор' && (
            <Link href="/admin" className="flex items-center gap-2 text-slate-700 hover:text-blue-600 font-bold transition-all text-sm hover:bg-white/10 p-2 rounded-xl">
                <Shield size={16} /><span>Админ</span>
            </Link>
        )}
        <button onClick={handleLogout} className="text-slate-600 hover:text-red-500 p-2.5 rounded-full hover:bg-white/20 transition-all">
          <LogOut size={20} />
        </button>
      </div>

      <div className="md:hidden">
        <button onClick={() => setIsMenuOpen(prev => !prev)} className="text-slate-700 p-2 rounded-full bg-white/30 transition-all">
          {isMenuOpen ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>

      {isMenuOpen && (
        <div className="absolute top-full mt-3 right-0 w-80 z-40 md:hidden animate-in slide-in-from-top-4 duration-300">
          <div className="bg-white/80 backdrop-blur-3xl shadow-2xl rounded-3xl p-4 border border-white/90 flex flex-col gap-2">
            <div className="flex flex-col items-start gap-2 border-b border-white/60 pb-4 mb-2">
                <h3 className="font-bold text-lg text-slate-800 px-2">Навигация</h3>
                 {userRole === 'Администратор' && <button onClick={handleLogoClick} className="flex items-center gap-3 w-full text-left px-4 py-3 rounded-2xl bg-white/40 text-slate-700 font-bold"><Home size={18} /><span>Портал</span></button>}
            </div>
            <div className="flex flex-col items-center gap-2">
              {renderNavLinks(true)}
            </div>
            <div className="border-t border-white/60 pt-4 mt-2 flex flex-col gap-2">
                {userRole === 'Администратор' && (
                    <Link href="/admin" onClick={() => setIsMenuOpen(false)} className="flex items-center gap-3 w-full text-left px-4 py-3 rounded-2xl bg-white/40 text-slate-700 font-bold">
                        <Shield size={18} /><span>Админ панел</span>
                    </Link>
                )}
                <button onClick={handleLogout} className="flex items-center gap-3 w-full text-left px-4 py-3 rounded-2xl bg-red-500/10 text-red-600 font-bold">
                    <LogOut size={18} /><span>Изход</span>
                </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
