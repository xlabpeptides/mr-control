"use client";
import { motion } from 'framer-motion';
import { Pizza } from 'lucide-react';

export default function PizzaLoader() {
  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <motion.div
        animate={{ rotate: 360 }}
        transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}
      >
        <Pizza size={64} className="text-orange-500" />
      </motion.div>
      <p className="text-slate-600">Зареждане на данни...</p>
    </div>
  );
}
