"use client";
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import Link from 'next/link';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    try {
      await signInWithEmailAndPassword(auth, email, password);
      router.push('/');
    } catch (error: unknown) {
        if (error instanceof Error) {
            setError(error.message);
        } else {
            setError('An unexpected error occurred');
        }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen">
      <div className="w-full max-w-md mx-auto">
        <form
          onSubmit={handleLogin}
          className="backdrop-blur-3xl bg-white/30 border border-white/50 rounded-[3rem] p-10 shadow-2xl"
        >
          <div className="flex flex-col items-center justify-center mb-8">
            <img src="/Bez-fon (1).png" alt="Mr. Control" className="h-36 w-auto drop-shadow-xl mb-3 hover:scale-105 transition-transform mt-4" />
            <p className="text-sm font-semibold text-slate-500 uppercase tracking-widest">
              Приложение на <span className="text-red-600 font-black">Mr. Pizza</span>
            </p>
          </div>
          <div className="text-center mb-10">
            <h1 className="text-4xl font-bold text-slate-800">Вход</h1>
            <p className="text-slate-600 mt-2">Добре дошъл отново в Mr. Control</p>
          </div>

          {error && <p className="bg-red-200 text-red-800 p-3 rounded-lg text-center mb-6">{error}</p>}

          <div className="space-y-6">
            <input
              type="email"
              placeholder="Имейл"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full p-4 bg-white/50 border border-white/60 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 placeholder-slate-500 text-slate-800"
            />
            <input
              type="password"
              placeholder="Парола"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="w-full p-4 bg-white/50 border border-white/60 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 placeholder-slate-500 text-slate-800"
            />
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full mt-8 p-4 bg-blue-500 text-white font-bold rounded-full hover:bg-blue-600 transition-all duration-300 disabled:bg-blue-300"
          >
            {isLoading ? 'Влизане...' : 'Вход'}
          </button>
          
          <p className="text-center mt-6 text-slate-600">
            Нямаш акаунт?{' '}
            <Link href="/register" className="font-semibold text-blue-600 hover:underline">
              Регистрация
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
