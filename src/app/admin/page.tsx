'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { db } from '@/lib/firebase';
import { collection, getDocs, doc, updateDoc, Timestamp } from 'firebase/firestore';
import { ArrowLeft, CheckCircle, XCircle, Edit, Trash2, User, Clock, Shield } from 'lucide-react';

interface User {
  id: string;
  name: string;
  email: string;
  role: string;
  status: 'active' | 'pending' | 'inactive';
  departments: string[];
  createdAt?: Timestamp; // Make createdAt optional to align with robust sorting
}

export default function AdminPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  
  const fetchUsers = async () => {
    setLoading(true);
    const usersCollection = collection(db, 'users');
    const usersSnapshot = await getDocs(usersCollection);
    const usersList = usersSnapshot.docs.map(doc => ({
      id: doc.id,
      ...(doc.data() as Omit<User, 'id'>)
    }));

    // Robust sorting: pending first, then by creation date (handles missing dates)
    usersList.sort((a, b) => {
        if (a.status === 'pending' && b.status !== 'pending') return -1;
        if (a.status !== 'pending' && b.status === 'pending') return 1;
        
        const timeA = a.createdAt?.toMillis?.() || 0;
        const timeB = b.createdAt?.toMillis?.() || 0;

        return timeB - timeA;
    });

    setUsers(usersList);
    setLoading(false);
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleUpdateStatus = async (userId: string, status: User['status']) => {
    if (!confirm(`Сигурни ли сте, че искате да промените статуса на този потребител?`)) return;
    try {
        const userDoc = doc(db, 'users', userId);
        await updateDoc(userDoc, { status });
        alert("Статусът е актуализиран успешно!");
        fetchUsers(); // Refresh the list
    } catch (error) {
        console.error("Грешка при актуализация на статуса:", error);
        alert("Възникна грешка. Моля, опитайте отново.");
    }
  };

  const getStatusChip = (status: User['status']) => {
      const statusStyles: any = {
          active: 'bg-green-100 text-green-800',
          pending: 'bg-yellow-100 text-yellow-800',
          inactive: 'bg-red-100 text-red-800',
      }
      const statusIcons: any = {
          active: <CheckCircle size={14} className="mr-1"/>,
          pending: <Clock size={14} className="mr-1"/>,
          inactive: <XCircle size={14} className="mr-1"/>,
      }
       const statusText: any = {
          active: 'Активен',
          pending: 'Чакащ',
          inactive: 'Неактивен',
      }
      return (
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyles[status]}`}>
              {statusIcons[status]} {statusText[status]}
          </span>
      )
  }

  return (
    <div className="p-4 md:p-8">
      <div className="mb-8">
        <Link href="/" className="inline-flex items-center gap-2 text-slate-600 hover:text-blue-600 font-bold transition-all">
            <ArrowLeft size={20} />
            <span>Назад към Портала</span>
        </Link>
      </div>
      <div className="bg-white/20 backdrop-blur-xl border border-white/50 shadow-2xl rounded-3xl p-8 w-full">
        <h1 className="text-4xl font-bold text-slate-800 mb-6">Управление на потребители</h1>
        
        {loading ? (
            <div className="text-center py-10 text-slate-600">Зареждане на потребителите...</div>
        ) : (
            <div className="space-y-4">
                {users.map(user => (
                    <div key={user.id} className="bg-white/60 rounded-xl p-4 flex flex-col md:flex-row justify-between items-start md:items-center shadow-md transition-all hover:shadow-lg hover:scale-[1.01]">
                        <div className="flex items-center gap-4 mb-4 md:mb-0">
                            <div className="bg-indigo-100 p-3 rounded-full"><User className="text-indigo-600" /></div>
                            <div>
                                <p className="font-bold text-slate-800 text-lg">{user.name}</p>
                                <p className="text-slate-600 text-sm">{user.email}</p>
                                <p className="text-slate-500 text-xs mt-1 flex items-center"><Shield size={12} className="mr-1"/> Роля: {user.role} | Отдели: {user.departments.join(', ') || 'Няма'}</p>
                            </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                            {getStatusChip(user.status)}
                            {user.status === 'pending' && (
                                <button onClick={() => handleUpdateStatus(user.id, 'active')} className="bg-green-500 hover:bg-green-600 text-white px-3 py-1 text-sm rounded-lg shadow-sm transition-all">Одобри</button>
                            )}
                             {user.status === 'active' && (
                                <button onClick={() => handleUpdateStatus(user.id, 'inactive')} className="bg-red-500 hover:bg-red-600 text-white px-3 py-1 text-sm rounded-lg shadow-sm transition-all">Деактивирай</button>
                            )}
                             {user.status === 'inactive' && (
                                <button onClick={() => handleUpdateStatus(user.id, 'active')} className="bg-blue-500 hover:bg-blue-600 text-white px-3 py-1 text-sm rounded-lg shadow-sm transition-all">Активирай</button>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        )}
      </div>
    </div>
  );
}
