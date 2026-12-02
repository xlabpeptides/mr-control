# Инструкции за публикуване на правилата за сигурност (Firestore & Storage)

> **Важно:** Промените по `firestore.rules` и `storage.rules` **НЕ се качват автоматично**. Собственикът ги публикува с отделна команда едва след проверка и тест в емулатора.

## Задължителен ред преди деплой на правилата

1. **Вземете UID на собственика от Firebase Console:**
   - Отворете **Firebase Console** -> проект `mr-control` -> **Authentication** -> **Users** -> колона **User UID** за акаунта `evgeni.gelov@gmail.com`.
   - В [`firestore.rules`](../firestore.rules) и [`storage.rules`](../storage.rules) заменете `'YOUR_FIREBASE_AUTH_UID'` с точния User UID.
2. **Архивирайте текущите живи правила:**
   - Копирайте и запазете текущите правила от **Firebase Console -> Firestore Database -> Rules** (и Storage -> Rules) преди промяна, за да можете да се върнете назад веднага при нужда.
3. **Проверете, че няма останал placeholder (иначе собственикът ще бъде заключен!):**
   ```bash
   grep -r "YOUR_FIREBASE_AUTH_UID" firestore.rules storage.rules src/
   ```
   *(Очакван резултат: 0 съвпадения в `firestore.rules` и `storage.rules`.)*
4. **Тествайте локално с Firebase Emulator Suite:**
   ```bash
   firebase emulators:start --only firestore,storage
   ```
   Проверете в симулатора / локално: вход с `evgeni.gelov@gmail.com`, запис в `erp_*` и качване на снимка при щета в `users/<UID>/erp-evidence/...`, както и отказ при чужд потребител или неизвестна колекция.
5. **Публикувайте правилата с отделна команда (НЕ чрез `npm run deploy`):**
   - `npm run deploy` в [`package.json`](../package.json) публикува **само хостинга** (`--only hosting`).
   - Правилата за база и файлове се публикуват изрично отделно:
     ```bash
     firebase deploy --only firestore:rules,storage --project mr-control
     ```
