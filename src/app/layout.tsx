import './globals.css';
import { Inter } from 'next/font/google';

const inter = Inter({ subsets: ['latin', 'cyrillic'] });

export const metadata = {
  title: "Mr. Control",
  description: "Система за управление и анализ на сигнали",
  icons: {
    icon: "/Logo.png",
    apple: "/Logo.png"
  }
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="bg">
      <body className={`${inter.className} relative min-h-screen bg-slate-50 overflow-x-hidden text-slate-800`}>
        {/* Blurred background circles for Apple Mesh effect */}
        <div className="fixed top-[-10%] left-[-10%] w-[600px] h-[600px] bg-blue-400/30 blur-[120px] rounded-full pointer-events-none z-0" />
        <div className="fixed bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-indigo-300/20 blur-[100px] rounded-full pointer-events-none z-0" />
        <div className="fixed top-[40%] left-[30%] w-[400px] h-[400px] bg-blue-200/20 blur-[80px] rounded-full pointer-events-none z-0" />
        
        {/* Main Content */}
        <main className="relative z-10 p-6 max-w-7xl mx-auto min-h-screen">
          {children}
        </main>
      </body>
    </html>
  );
}
