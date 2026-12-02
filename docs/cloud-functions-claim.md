# Автоматичен имейл Стоп-сигнал по рекламация (ТЗ т. 2.5)

> **Статус:** Кодът е подготвен в [`docs/examples/claim-stop-signal-function.ts.txt`](examples/claim-stop-signal-function.ts.txt), но **НЕ е деплойнат**.

## Защо не е деплойнато автоматично
1. **Firebase Blaze план (Pay-as-you-go):** Cloud Functions v2 и разширението *Trigger Email from Firestore* изискват проектът `mr-control` да бъде на Blaze тарифен план (Spark безплатният план не поддържа външен SMTP / Cloud Functions). При малко вътрешно ползване цената обикновено е €0/месец в рамките на безплатните квоти, но активирането изисква кредитна карта от собственика.
2. Потребителското изискване забранява `firebase deploy` без изрично потвърждение.

## Стъпки при решение за активиране от собственика
1. В Firebase Console -> `mr-control` преминете към **Blaze** план (с бюджетен лимит, напр. $5/мес).
2. Инсталирайте официалното разширение **Trigger Email from Firestore** (`firebase/firestore-send-email`), конфигурирано с SMTP акаунт (напр. Gmail App Password / фирмен SMTP) за колекция `mail`.
3. Добавете в `functions/` стандартния `package.json` (`firebase-admin`, `firebase-functions@^6`, `typescript`) и задайте environment variable `ERP_STOP_SIGNAL_RECIPIENT=evgeni.gelov@gmail.com`.
4. Деплойнете само функцията:
   ```bash
   firebase deploy --only functions:onClaimStopSignalEmail --project mr-control
   ```
