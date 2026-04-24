'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { auth, db } from '@/lib/firebase';
import { doc, getDoc, collection, addDoc, getDocs, Timestamp } from 'firebase/firestore';
import { Plus, Trash2, ChevronDown } from 'lucide-react';

// ---[ Type Definitions ]---
interface Deviation {
  id: number;
  product: string;
  station: string;
  type: string;
  description: string;
}

interface AuditFormState {
  auditId: string;
  auditType: string;
  auditDate: string;
  location: string;
  auditor: string;
  shiftManager: string;
  closingManager: string;
  ggzggShift: string;
  ggzggClosing: string;
  hasDeviations: 'Да' | 'Не' | null;
  deviations: Deviation[];
  hasPenalty: 'Да' | 'Не' | null;
  penaltyName: string;
  score: number;
}

// ---[ Helper Component Prop Types ]---
type InputProps = { label: string } & React.ComponentProps<'input'>;
type SelectProps = { label: string; options: readonly string[] } & React.ComponentProps<'select'>;
type TextareaProps = { label: string } & React.ComponentProps<'textarea'>;
type AutocompleteProps = {
  label: string;
  suggestions: string[];
} & React.ComponentProps<'input'>;
type RadioGroupProps = {
  label: string;
  name: string;
  value: string | null;
  options: readonly string[];
  onChange: (value: string) => void;
};


// ---[ Constants ]---
const initialFormState: AuditFormState = {
  auditId: '',
  auditType: '',
  auditDate: new Date().toISOString().split('T')[0],
  location: '',
  auditor: '',
  shiftManager: '',
  closingManager: '',
  ggzggShift: '',
  ggzggClosing: '',
  hasDeviations: null,
  deviations: [],
  hasPenalty: null,
  penaltyName: '',
  score: 100,
};

const deviationTypes: { readonly [key: string]: number } = {
  'Срок на годност': 10,
  'Хигиена: Работни плотове и уреди': 3,
  'Хигиена: Лична и облекло': 3,
  'Неправилно съхранение': 3,
  'Неспазен стандарт/процес': 3,
  'Грамаж': 3,
  'Техническа неизправност': 3,
  'Липса на продукт/заготовка': 3,
  'Хигиена: Помещения (под, стени, салон)': 1,
  'Проблем с етикет': 1,
  'Друго козметично': 1,
};

const locations = ["Парадайс", "България", "Младост", "Вапцаров", "Цех"] as const;
const auditTypes = ["Хигиена - Кухня", "Хигиена - Бар/Салон", "Подготовка и приоритети"] as const;
const stations = ["Топла Кухня", "Студена Кухня", "ББК", "Пици", "Фритюрници", "Шпикер", "Миялно", "Камера склад", "Фризер склад", "Подготвително", "Сладкарско", "Тесто", "Сух Склад", "Вход", "Салон", "Бар", "Сервитьорски станции", "Тоалетни", "Градина", "Служебни помещения"] as const;

// ---[ Main Component ]---
export default function NewAuditModule() {
  const [form, setForm] = useState<AuditFormState>(initialFormState);
  const [loading, setLoading] = useState(true);
  const [successMessage, setSuccessMessage] = useState('');
  const [previousManagers, setPreviousManagers] = useState<string[]>([]);
  const [auditorName, setAuditorName] = useState('');

  const generateAuditId = () => `MRP${Math.floor(100000 + Math.random() * 900000)}`;

  const resetForm = useCallback(() => {
    setForm({ ...initialFormState, auditId: generateAuditId(), auditor: auditorName });
    setSuccessMessage('Проверката е успешно записана!');
    setTimeout(() => setSuccessMessage(''), 4000);
  }, [auditorName]);

  useEffect(() => {
    const fetchManagerSuggestions = async () => {
      try {
        const auditsCollection = collection(db, 'controlling_audits');
        const auditsSnapshot = await getDocs(auditsCollection);
        const managers = new Set<string>();
        auditsSnapshot.forEach(doc => {
          const data = doc.data();
          if (data.shiftManager) managers.add(data.shiftManager);
          if (data.closingManager) managers.add(data.closingManager);
          if (data.ggzggShift) managers.add(data.ggzggShift);
          if (data.ggzggClosing) managers.add(data.ggzggClosing);
        });
        setPreviousManagers(Array.from(managers));
      } catch (error) {
        console.error("Failed to fetch manager suggestions:", error);
      }
    };

    const unsubscribe = onAuthStateChanged(auth, async (user: FirebaseUser | null) => {
        setLoading(true);
        if (user) {
            try {
                const userRef = doc(db, 'users', user.uid);
                const userSnap = await getDoc(userRef);
                const name = userSnap.exists() ? userSnap.data().name : 'Anonymous User';
                setAuditorName(name);
                setForm(prev => ({ ...prev, auditor: name, auditId: prev.auditId || generateAuditId(), auditType: initialFormState.auditType, location: initialFormState.location }));
                await fetchManagerSuggestions();
            } catch (error) {
                console.error("Failed to fetch user data:", error);
            } 
        } else {
            setAuditorName('');
        }
        setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const calculateScore = useCallback((deviations: Deviation[]) => {
    const totalPoints = deviations.reduce((sum, dev) => sum + (deviationTypes[dev.type] || 0), 0);
    return 100 - totalPoints;
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  };

  const handleAddDeviation = () => {
    const newDeviation: Deviation = { 
        id: Date.now(), 
        product: '', 
        station: '', 
        type: '', 
        description: '' 
    };
    setForm(prev => ({ ...prev, deviations: [...prev.deviations, newDeviation] }));
  };

  const handleRemoveDeviation = (id: number) => {
    setForm(prev => {
        const newDeviations = prev.deviations.filter(d => d.id !== id);
        return { ...prev, deviations: newDeviations, score: calculateScore(newDeviations) };
    });
  };

  const handleDeviationChange = (id: number, field: keyof Deviation, value: string) => {
    setForm(prev => {
      const newDeviations = prev.deviations.map(d => d.id === id ? { ...d, [field]: value } : d);
      const newScore = calculateScore(newDeviations);
      return { ...prev, deviations: newDeviations, score: newScore };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.auditType || !form.location) {
        alert('Моля, изберете Тип проверка и Обект!');
        return;
    }
    if (form.hasDeviations === 'Да' && form.deviations.some(d => !d.station || !d.type || !d.description)) {
        alert('Моля, попълнете Станция, Тип и Описание за всички добавени отклонения!');
        return;
    }

    setLoading(true);
    try {
      await addDoc(collection(db, 'controlling_audits'), {
        ...form,
        createdAt: Timestamp.fromDate(new Date()),
      });
      resetForm();
    } catch (error) {
      console.error("Error submitting audit: ", error);
      alert('Възникна грешка при записа на проверката.');
    }
    setLoading(false);
  };
  
  const getScoreColor = (score: number) => {
      if(score >= 90) return 'text-green-500';
      if(score >= 80) return 'text-orange-500';
      return 'text-red-500';
  }

  return (
    <div className="bg-white/20 backdrop-blur-2xl border border-white/30 shadow-2xl rounded-3xl p-4 md:p-6 lg:p-8 max-w-6xl mx-auto">
      <h2 className="text-2xl md:text-3xl font-bold text-slate-800 mb-8">Нова проверка</h2>
      
      {loading && !successMessage ? (
        <div className="text-center p-10 text-slate-600">Зареждане на данни...</div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-8">
        {successMessage && (
            <div className="bg-green-100 border-l-4 border-green-500 text-green-700 p-4 rounded-lg mb-6 shadow-md">
                <p className="font-bold">Успех!</p>
                <p>{successMessage} Нов номер на проверка: {form.auditId}</p>
            </div>
        )}

          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-4">
            <InputField label="Пореден номер" name="auditId" value={form.auditId} readOnly />
            <SelectField label="Тип проверка" name="auditType" value={form.auditType} options={auditTypes} onChange={handleInputChange} required />
            <InputField label="Дата" name="auditDate" type="date" value={form.auditDate} onChange={handleInputChange} required />
            <SelectField label="Обект" name="location" value={form.location} options={locations} onChange={handleInputChange} required />
            <InputField label="Проверяващ" name="auditor" value={form.auditor} readOnly />
          </div>

          <div className="border-t border-white/40 pt-8">
            <h3 className="text-xl font-bold text-slate-700 mb-5">Мениджъри</h3>
            <div className="grid grid-cols-2 gap-x-6 gap-y-4">
              <AutocompleteField label="Мениджър на смяна" name="shiftManager" value={form.shiftManager} onChange={handleInputChange} suggestions={previousManagers} />
              {form.auditType !== "Подготовка и приоритети" && (
                 <AutocompleteField label="Мениджър затваряне" name="closingManager" value={form.closingManager} onChange={handleInputChange} suggestions={previousManagers} />
              )}
              {form.auditType !== "Хигиена - Бар/Салон" && form.auditType !== "Подготовка и приоритети" && (
                  <>
                      <AutocompleteField label="ГГ/ЗГГ на смяна" name="ggzggShift" value={form.ggzggShift} onChange={handleInputChange} suggestions={previousManagers} />
                      <AutocompleteField label="ГГ/ЗГГ затваряне" name="ggzggClosing" value={form.ggzggClosing} onChange={handleInputChange} suggestions={previousManagers} />
                  </>
              )}
            </div>
          </div>

          <div className="border-t border-white/40 pt-8">
            <RadioGroup label="Има ли констатирани отклонения?" name="hasDeviations" value={form.hasDeviations} options={['Да', 'Не']} onChange={(val) => setForm(prev => ({...prev, hasDeviations: val as any, deviations: val === 'Не' ? [] : prev.deviations, score: val === 'Не' ? 100 : calculateScore(prev.deviations) }))} />
            
            {form.hasDeviations === 'Да' && (
              <div className="mt-6 space-y-4">
                {form.deviations.map((dev, index) => (
                  <div key={dev.id} className="bg-white/10 hover:bg-white/20 p-4 rounded-xl border border-white/20 shadow-sm relative transition-all pt-10 md:pt-4">
                    <span className="absolute top-3 left-4 font-bold text-slate-500 text-sm">Отклонение #{index + 1}</span>
                    <button type="button" onClick={() => handleRemoveDeviation(dev.id)} className="absolute top-3 right-3 text-red-400 hover:text-red-600 p-1 rounded-full bg-white/30 hover:bg-white/50 transition"><Trash2 size={16} /></button>
                     
                     <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <InputField label="Продукт/Оборудване" name="product" value={dev.product} onChange={(e) => handleDeviationChange(dev.id, 'product', e.target.value)} />
                        <SelectField label="Станция" name="station" value={dev.station} options={stations} onChange={(e) => handleDeviationChange(dev.id, 'station', e.target.value)} required/>
                        <SelectField label="Тип отклонение" name="type" value={dev.type} options={Object.keys(deviationTypes)} onChange={(e) => handleDeviationChange(dev.id, 'type', e.target.value)} required/>
                     </div>
                     <div className="mt-4">
                        <TextareaField label="Описание" name="description" value={dev.description} onChange={(e) => handleDeviationChange(dev.id, 'description', e.target.value)} required/>
                     </div>
                  </div>
                ))}
                 <button type="button" onClick={handleAddDeviation} className="flex items-center justify-center w-full gap-2 bg-white/20 hover:bg-white/30 border border-white/40 text-slate-700 px-4 py-3 rounded-xl transition-all shadow-sm font-semibold">
                    <Plus size={18} /> Добави отклонение
                 </button>
              </div>
            )}
          </div>
          
          <div className="border-t border-white/40 pt-8">
            <RadioGroup label="Има ли издадени ПП/ПНФС?" name="hasPenalty" value={form.hasPenalty} options={['Да', 'Не']} onChange={(val) => setForm(prev => ({...prev, hasPenalty: val as any, penaltyName: val === 'Не' ? '' : prev.penaltyName}))} />
            {form.hasPenalty === 'Да' && (
                <div className="mt-5">
                    <InputField label="Име и Фамилия на глобения" name="penaltyName" value={form.penaltyName} onChange={handleInputChange} placeholder="Въведете име..." required />
                </div>
            )}
          </div>

          <div className="flex flex-col md:flex-row justify-between items-center gap-4 bg-white/40 p-5 rounded-2xl border border-white/60 mt-8 shadow-lg">
              <div className="text-center md:text-left flex items-center gap-3">
                <span className="text-lg font-semibold text-slate-700 uppercase tracking-wider">Краен резултат:</span>
                <span className={`text-4xl font-black ${getScoreColor(form.score)} drop-shadow-md`}>{form.score}%</span>
              </div>
              {(form.hasDeviations === 'Не' || (form.hasDeviations === 'Да' && form.deviations.length > 0)) && (
                 <button type="submit" disabled={loading} className="w-full md:w-auto bg-emerald-500 text-white font-bold px-10 py-4 rounded-xl hover:bg-emerald-600 transition-all shadow-lg disabled:bg-slate-400 disabled:cursor-not-allowed transform hover:scale-105">
                    {loading ? 'Записване...' : 'Приключи проверката'}
                 </button>
              )}
          </div>
        </form>
      )}
    </div>
  );
}

// ---[ Form Field Helper Components ]---

const InputField = ({ label, ...props }: InputProps) => (
  <div className="w-full">
    <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">{label}</label>
    <input {...props} className={`block w-full px-3 py-2.5 bg-white/70 border border-slate-300/70 rounded-lg shadow-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm transition ${props.readOnly ? 'bg-slate-200 cursor-not-allowed opacity-70' : ''}`} />
  </div>
);

const SelectField = ({ label, options, ...props }: SelectProps) => (
  <div className="w-full">
    <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">{label}</label>
    <div className="relative">
        <select {...props} className={`appearance-none block w-full px-3 py-2.5 bg-white/70 border border-slate-300/70 rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm transition ${props.value === "" ? "text-slate-400" : "text-slate-800"}`}>
          <option value="" disabled>Избери...</option>
          {options.map(opt => <option key={opt} value={opt} className="text-slate-800">{opt}</option>)}
        </select>
        <ChevronDown size={20} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
    </div>
  </div>
);

const TextareaField = ({ label, ...props }: TextareaProps) => (
    <div className="w-full">
        <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">{label}</label>
        <textarea {...props} rows={2} className="block w-full px-3 py-2.5 bg-white/70 border border-slate-300/70 rounded-lg shadow-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm transition"></textarea>
    </div>
);

const AutocompleteField = ({ label, suggestions, ...props }: AutocompleteProps) => (
  <div className="w-full">
    <label htmlFor={props.name} className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">{label}</label>
    <input list={`${props.name}-list`} {...props} className="block w-full px-3 py-2.5 bg-white/70 border border-slate-300/70 rounded-lg shadow-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm transition" />
    <datalist id={`${props.name}-list`}>
      {suggestions.map(s => <option key={s} value={s} />)}
    </datalist>
  </div>
);

const RadioGroup = ({ label, name, value, options, onChange }: RadioGroupProps) => (
    <div>
        <label className="block text-lg font-bold text-slate-700 mb-3">{label}</label>
        <div className="flex items-center gap-6">
            {options.map(opt => (
                <label key={opt} className="flex items-center gap-2.5 cursor-pointer">
                    <input type="radio" name={name} value={opt} checked={value === opt} onChange={(e) => onChange(e.target.value)} className="h-5 w-5 text-blue-600 focus:ring-blue-500 border-slate-400 bg-white/80 shadow-sm" />
                    <span className="font-semibold text-slate-700 text-md">{opt}</span>
                </label>
            ))}
        </div>
    </div>
);