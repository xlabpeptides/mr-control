'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createUserWithEmailAndPassword } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import Link from 'next/link';

export default function RegisterPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [department, setDepartment] = useState('Доставки');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      await setDoc(doc(db, 'users', user.uid), {
        name: name,
        email: email,
        departments: [department], // Save as an array
        role: department, // Set role from department dropdown
        status: "pending"
      });

      alert("Успешна регистрация! Вашият профил е създаден и очаква одобрение от администратор.");
      router.push('/login');
    } catch (error: any) {
      if (error instanceof Error) {
        setError(error.message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen">
      <div className="w-full max-w-md mx-auto">
        <form
          onSubmit={handleRegister}
          className="backdrop-blur-3xl bg-white/30 border border-white/50 rounded-[3rem] p-10 shadow-2xl"
        >
          <div className="text-center mb-10">
            <h1 className="text-4xl font-bold text-slate-800">Създай Акаунт</h1>
            <p className="text-slate-600 mt-2">Присъедини се към Mr. Control</p>
          </div>

          {error && <p className="bg-red-200 text-red-800 p-3 rounded-lg text-center mb-6">{error}</p>}

          <div className="space-y-6">
            <input
              type="text"
              placeholder="Имена"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full p-4 bg-white/50 border border-white/60 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 placeholder-slate-500 text-slate-800"
            />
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
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              required
              className="w-full p-4 bg-white/50 border border-white/60 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 text-slate-800"
            >
              <option>Доставки</option>
              <option>Счетоводство</option>
              <option>Контролинг</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full mt-8 p-4 bg-blue-500 text-white font-bold rounded-full hover:bg-blue-600 transition-all duration-300 disabled:bg-blue-300"
          >
            {isLoading ? 'Създаване...' : 'Регистрация'}
          </button>
          
          <p className="text-center mt-6 text-slate-600">
            Имаш акаунт?{' '}
            <Link href="/login" className="font-semibold text-blue-600 hover:underline">
              Вход
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
