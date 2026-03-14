'use client';
import React, { useState, useEffect } from 'react';
import { auth, db } from '@/lib/firebase';
import { doc, getDoc, collection, getDocs, updateDoc } from "firebase/firestore";
import { onAuthStateChanged, sendPasswordResetEmail } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';

const ALL_DEPARTMENTS = ["Доставки", "Счетоводство"];

type User = {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  departments: string[];
  // Local state for edits
  selectedRole: string;
  selectedStatus: string;
  selectedDepartments: string[];
};

export default function AdminPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const fetchUsers = async () => {
    setLoading(true);
    const usersCollection = collection(db, 'users');
    const usersSnapshot = await getDocs(usersCollection);
    const usersList = usersSnapshot.docs.map(doc => {
      const data = doc.data();
      const departments = Array.isArray(data.departments) 
        ? data.departments 
        : (data.department ? [data.department] : []);
      return {
        id: doc.id,
        name: data.name || "Липсва име",
        email: data.email,
        role: data.role,
        status: data.status,
        departments: departments,
        selectedRole: data.role,
        selectedStatus: data.status,
        selectedDepartments: departments,
      };
    }) as User[];
    setUsers(usersList);
    setLoading(false);
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        const userRef = doc(db, 'users', user.uid);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists() && (userSnap.data().role === 'Администратор' || user.email === 'e.georgiev@mrpizza.bg')) {
          fetchUsers();
        } else {
          router.push('/');
        }
      } else {
        router.push('/login');
      }
    });
    return () => unsubscribe();
  }, [router]);

  const handleUserUpdate = <K extends keyof User>(userId: string, field: K, value: User[K]) => {
    setUsers(users.map(user => user.id === userId ? { ...user, [field]: value } : user));
  };
  
  const handleDepartmentChange = (userId: string, department: string, isChecked: boolean) => {
    setUsers(users.map(user => {
      if (user.id === userId) {
        const currentDepartments = user.selectedDepartments || [];
        const newDepartments = isChecked 
          ? [...currentDepartments, department]
          : currentDepartments.filter(d => d !== department);
        return { ...user, selectedDepartments: newDepartments };
      }
      return user;
    }));
  };

  const handleSaveChanges = async (userId: string) => {
    const userToSave = users.find(u => u.id === userId);
    if (!userToSave) return;

    const userRef = doc(db, 'users', userId);
    try {
      await updateDoc(userRef, {
        status: userToSave.selectedStatus,
        role: userToSave.selectedRole,
        departments: userToSave.selectedDepartments || [],
      });
      setUsers(users.map(u => u.id === userId ? { ...u, status: u.selectedStatus, role: u.selectedRole, departments: u.selectedDepartments } : u));
      alert("Успешно запазено!");
    } catch (error) {
      console.error("Error updating user:", error);
      alert("Грешка при запазване.");
    }
  };

  const handleResetPassword = async (email: string) => {
    try {
      await sendPasswordResetEmail(auth, email);
      alert('Линк за нова парола е изпратен на: ' + email);
    } catch (error) {
      console.error("Error sending password reset email:", error);
      alert("Грешка при изпращане на имейл.");
    }
  };

  if (loading) {
    return <Header userName="Admin" />;
  }

  return (
    <>
      <Header userName="Admin" />
      <div className="p-4 md:p-8">
        <h1 className="text-3xl font-bold text-slate-800 mb-8">Административен панел</h1>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {users.map(user => (
            <div key={user.id} className="bg-white/50 backdrop-blur-xl border border-white/60 rounded-2xl p-6 shadow-lg flex flex-col">
              <h2 className="text-xl font-bold text-slate-800">{user.name}</h2>
              <p className="text-slate-600 mb-4">{user.email}</p>
              
              <div className="flex-grow space-y-4 mb-6">
                <div className="flex items-center">
                  <span className="w-20 font-semibold">Статус:</span>
                  <select
                    value={user.selectedStatus}
                    onChange={(e) => handleUserUpdate(user.id, 'selectedStatus', e.target.value)}
                    className="flex-1 bg-white/60 border border-white/80 rounded-lg px-3 py-1 text-slate-800 outline-none focus:ring-2 focus:ring-blue-400"
                  >
                    <option value="pending">pending</option>
                    <option value="active">active</option>
                    <option value="inactive">inactive</option>
                  </select>
                </div>
                <div className="flex items-center">
                  <span className="w-20 font-semibold">Роля:</span>
                  <select
                    value={user.selectedRole}
                    onChange={(e) => handleUserUpdate(user.id, 'selectedRole', e.target.value)}
                    className="flex-1 bg-white/60 border border-white/80 rounded-lg px-3 py-1 text-slate-800 outline-none focus:ring-2 focus:ring-blue-400"
                  >
                    <option value="Потребител">Потребител</option>
                    <option value="Администратор">Администратор</option>
                  </select>
                </div>
                <div>
                  <span className="w-20 font-semibold mb-2 block">Ресори:</span>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {ALL_DEPARTMENTS.map(dept => (
                      <label key={dept} className="flex items-center gap-2 text-slate-700 font-medium">
                        <input
                          type="checkbox"
                          checked={(user.selectedDepartments || []).includes(dept)}
                          onChange={(e) => handleDepartmentChange(user.id, dept, e.target.checked)}
                          className="h-5 w-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 bg-white/50"
                        />
                        {dept}
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 mt-auto">
                <button
                  onClick={() => handleSaveChanges(user.id)}
                  className="flex-1 bg-green-500 hover:bg-green-600 text-white px-4 py-2 rounded-xl font-bold transition-all"
                >
                  Запази
                </button>
                <button
                  onClick={() => handleResetPassword(user.email)}
                  className="flex-1 bg-amber-500 hover:bg-amber-600 text-white px-4 py-2 rounded-xl font-bold transition-all"
                >
                  Нова Парола
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
