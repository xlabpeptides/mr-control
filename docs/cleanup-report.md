# Доклад за почистване и одит на файловете (P3.1 и P3.2)

> **Забележка:** При този одит **НЕ са изтривани никакви файлове**. Изброените по-долу кандидати са само за преглед от собственика.

## P3.1 — Статус на хост файловете на Mr. Control (`src/app/` и `public/`)

- При по-ранното експортиране на ZIP архива `ARTEKS_ERP_Source_Code.zip` бяха опаковани само файловете в `src/components/erp/` и `src/lib/erp/`, поради което в него липсваха `src/app/` и `public/`.
- **В реалния проект (работната директория):**
  - `src/app/page.tsx` — **съществува** (рендерира `App`).
  - `src/app/globals.css` — **съществува** (стилове на Mr. Control).
  - `src/app/layout.tsx` — **съществува** (метаданни „Артекс Контрол“, манифест и икони).
  - `public/` — **съществува** и съдържа `manifest.json`, `sw.js`, `artex-logo.png`, `artex-icon-192.png`, `artex-icon-512.png`, `apple-touch-icon.png`, `icon.png`.

## P3.2 — Проверка за реално използване на файлове и артефакти

### Активно използвани файлове на Mr. Control (**ДА НЕ СЕ ТРИЯТ!**)
- `src/components/App.tsx` — Основна обвивка за автентикация, навигация и преход към ERP (`#/erp`, `#/erp-pitch`).
- `src/lib/questions.ts` — Активно използван в `HomeHubView.tsx`, `AnalyticsView.tsx`, `OfficeView.tsx`, `ReportView.tsx`, `SiteView.tsx`, `ui.tsx`, `report.ts`, `store.ts`.
- `src/lib/store.ts` — Активно използван в `App.tsx`, всички Mr. Control изгледи и `context.tsx` (`track`).
- `src/lib/types.ts` — Модели на Mr. Control (`Site`, `OfficeData`, `RegisterKind`, и др.).
- `src/app/layout.tsx` — Има коректни метаданни за „Артекс Контрол“ (може по желание да се разшири описанието да споменава и АРТЕКС ERP).

### Кандидати за безопасно изтриване / преместване от собственика
1. **Стари ZIP архиви в корена на проекта (~918 KB общо):**
   - `ARTEKS_ERP_3D_Presentation_And_Full_ERP.zip` (251 KB)
   - `ARTEKS_ERP_3D_Presentation_Code.zip` (64 KB)
   - `ARTEKS_ERP_3D_Presentation_SourceCode.zip` (261 KB)
   - `ARTEKS_ERP_Source_Code.zip` (343 KB)
   *(Създадени за сваляне на код; не се използват от приложението или build процеса.)*
2. **Неизползвани шаблонни SVG икони на Next.js в `public/` (ако не се ползват в `blueprint.md` / README):**
   - `public/file.svg` (проверен с `grep` — 0 употреби в `src/`)
   - `public/globe.svg` (0 употреби в `src/`)
   - `public/next.svg` (0 употреби в `src/`)
   - `public/vercel.svg` (0 употреби в `src/`)
   - `public/window.svg` (0 употреби в `src/`)
3. **Документация от начален шаблон (за преглед, не влияят на build-а):**
   - `blueprint.md` / `GEMINI.md`
