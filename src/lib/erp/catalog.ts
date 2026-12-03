import type {
  ErpAuditLogEntry,
  ErpStateSnapshot,
  MenuEntry,
  MenuRootItem,
  MenuSubItem,
  ModuleNumber,
  NfrItem,
  RoleDefinition,
  RoleId,
  SpecImplStatus,
  SpecItem,
  SpecPriority,
  SpecProgressRecord,
  SpecStage,
} from './types';

export const ERP_MODULE_NAMES: Record<ModuleNumber, string> = {
  1: 'Таблет интерфейс „Рампа и Обект“',
  2: 'Централен склад, Заприхождаване и Лимити',
  3: 'Снабдяване, ПТО Баери и Офертен трезор',
  4: 'Машини (ДМА), Инструменти и Кофраж',
  5: 'Бетон, Арматура и Скрап контрол',
  6: 'Периметър, AI Камери и Автоматичен портал',
  7: 'Автопарк, GPS, Земни маси и Механизация',
  8: 'Подизпълнители, Персонал и Контрол на Акт 19',
  9: 'Клиентски промени (VIP имоти)',
  10: 'Команден център Контролинг, Лог и Ревизии',
  11: 'Справки, Себестойност и Финансов ефект (ROI)',
  12: 'Линеен календарен график и Прогнозен радар',
};

export const SHORT_MODULE_COLUMNS = [
  'Табло',
  'Рампа',
  'Склад',
  'Снабдяване',
  'Машини',
  'Бетон',
  'AI / портал',
  'GPS',
  'Акт 19',
  'VIP',
  'Админ',
  'KPI',
  'Графици',
] as const;

export const STAGE_LABELS: Record<SpecStage, string> = {
  a: 'Етап 1А',
  b: 'Етап 1Б',
  c: 'Етап 2',
};

export const PRIORITY_LABELS: Record<SpecPriority, string> = {
  Must: 'Задължително',
  Should: 'Препоръчително',
  Could: 'Опционално',
};

export const IMPL_STATUS_LABELS: Record<SpecImplStatus, string> = {
  pending: 'Предстои',
  in_progress: 'В разработка',
  done: 'Реализирано',
  external_integration: 'Изисква външна интеграция',
};

export const ACCESS_LABELS: Record<string, string> = {
  e: 'Пълен достъп (e)',
  p: 'Писане в модул (p)',
  v: 'Само преглед (v)',
  '-': 'Няма достъп (-)',
};

export const ERP_ROLES: Record<RoleId, RoleDefinition> = {
  storekeeper: {
    order: 1,
    id: 'storekeeper',
    name: 'Отговорник приобектов склад (Домакин на обект)',
    shortName: 'Домакин обект',
    device: 'Индустриален таблет (Терминален режим)',
    matrix: 'ee--pp-------',
    hidePrices: true,
    siteScoped: true,
    summary:
      'Работи само в зачисления си обект през таблетен терминал с 3 големи бутона: Прием, Изпращане/Трансфер и Предаване на бригада/машина. Поддържа офлайн опашка до 20 операции.',
    forbiddenSummary:
      'Без цени, фактури, оферти, КСС лимити, галерия с файлове, изтриване или достъп до други обекти.',
  },
  cs: {
    order: 2,
    id: 'cs',
    name: 'Началник Централен склад (ЦС)',
    shortName: 'Нач. ЦС',
    device: 'Таблет за рампата + компютър в ЦС',
    matrix: 'eeppeppp--p-e',
    summary:
      'Управлява наличностите в ЦС, вътрешните заявки от баери, върнатите отворени ролки, кофражния двор (Модул 12) и рекламации на рампата. Наличностите в ЦС се виждат при 3.5 проверка.',
    forbiddenSummary:
      'Няма право на външни поръчки към доставчици, оферти от баери и Модул 11 (Себестойност и Финанси).',
  },
  site_manager: {
    order: 3,
    id: 'site_manager',
    name: 'Технически ръководител на обект (ТР)',
    shortName: 'Техн. ръководител',
    device: 'Таблет / телефон на обект',
    matrix: 'eevppe-pevp-p',
    hidePrices: true,
    siteScoped: true,
    summary:
      'Само за зачисления обект: опростени заявки (авто-насочени по баер групи), 2-стъпково потвърждение на трансфери с разпределение по сграда/бригада (1.10), бетон/скрап/контейнери, брак/преработка/непредвидени СМР, касови бележки, ревизии на чертежи и завършен етап.',
    forbiddenSummary:
      'Без избор на доставчици, без оферти, без цени и без редакция на КСС лимити.',
  },
  buyer: {
    order: 4,
    id: 'buyer',
    name: 'Баер в ПТО / Снабдяване (вкл. Баер Машини ДМА)',
    shortName: 'Баер в ПТО',
    device: 'Компютър в офиса (+ Заместник)',
    matrix: 'eppeep-pppp-p',
    summary:
      'Филтрира заявки по продуктови групи с възможност за делегиран заместник със срок. Проверява наличности в ЦС и Свободен буфер (3.5), събира оферти в Сейф (3.6), издава електронни поръчки, паспорти на ДМА и приоритизира фактури.',
    forbiddenSummary:
      'Без промяна на КСС бюджети; при >10% ценови скок или покупка под 100 € без причина системата генерира червена аларма.',
  },
  operator: {
    order: 5,
    id: 'operator',
    name: 'Оператор „Заприхождаване, Банкови файлове и База“',
    shortName: 'Оператор офис',
    device: 'Компютър в офиса, два монитора (Разделен екран)',
    matrix: 'eppppp--ppp--',
    summary:
      'Заприхождаване на разделен екран (2.1/2.2), Мапинг речник (2.3), контрол на липсващи оригинали >3 дни, ежедневен банков файл с AI съвпадение % и експорт за Счетоводство (3.7), 4 масови Excel шаблона (10.5) и Слепи ABC протоколи.',
    forbiddenSummary:
      'Не променя глобални настройки и не одобрява еднолично сторно в затворен период.',
  },
  inspector: {
    order: 6,
    id: 'inspector',
    name: 'Мобилен теренен ревизор (Инспектор Контролинг)',
    shortName: 'Инспектор',
    device: 'Таблет с GPS, камера и USB-C RFID четец',
    matrix: 'epeveppe--evv',
    summary:
      'Извършва слепи ABC одити (без да вижда очакваните количества), теренни инспекции с GPS + чеклист + снимки и доклад с риск % в PDF (10.3), ревизии на отворени ролки и кофраж, маркира Свободен буфер (2.9), QR на ДМА и вибрационни проверки на наемни машини (7.3).',
    forbiddenSummary:
      'Няма право да създава поръчки, да променя цени или да редактира глобални настройки.',
  },
  tpo: {
    order: 7,
    id: 'tpo',
    name: 'Архитектура, Конструктори и ПТО',
    shortName: 'Архитектура / ПТО',
    device: 'Компютър в офиса',
    matrix: 'eppp-p-ppp-ve',
    summary:
      'Качва ревизии на чертежи с авто-деактивация на стари версии и известие до ТР (2.10), поддържа РЗП и разходни норми в каталога (2.7), спецификации Бетон/Арматура, Линеен график (M12), Акт 19 Excel импорт и ВИП анекси с авто-намаляване на КСС лимит (9.1).',
    forbiddenSummary:
      'Не одобрява фактури за плащане и не извършва складови сторно операции.',
  },
  okd: {
    order: 8,
    id: 'okd',
    name: 'Ръководител „Оперативен контролинг“ (Админ)',
    shortName: 'Ръководител ОКД',
    device: 'Десктоп контролен център + смартфон',
    matrix: 'eeeeeeeeeeeee',
    summary:
      'Пълно администриране на всички 12 модула, Матрица на достъпа, 08:00 AI Брифинг, Алармен център с ескалация, твърди блокировки, 2-ро одобрение на Сторно и пълен одитен журнал (видим само за четене за Изп. директор).',
    forbiddenSummary:
      'Всяко административно действие, промяна на настройка, цена, договор или права се записва в неизтриваемия одитен журнал.',
  },
  ceo: {
    order: 9,
    id: 'ceo',
    name: 'Изпълнителен директор',
    shortName: 'Изп. директор',
    device: 'Десктоп + смартфон (Само за четене 360°)',
    matrix: 'vvvvvvvvvvvvv',
    readOnly: true,
    summary:
      'Само четене на цялата система: себестойност на 1 клик (11.1), €/м² РЗП сравнение (11.2), активност на контролинг екипа (11.3), 2-колонен ROI ефект (11.4), дисциплинен рейтинг (11.5) и пълен одитен журнал включително действията на Админ.',
    forbiddenSummary:
      'Строго само за четене — не променя оперативни данни, документи или настройки.',
  },
  accounting: {
    order: 10,
    id: 'accounting',
    name: 'Счетоводство (Автоматичен обмен) & Работници с чип',
    shortName: 'Счетоводство / Чип',
    device: 'Автоматичен банков/Excel обмен + NFC четец',
    matrix: 'v-vv---------',
    readOnly: true,
    summary:
      'Без оперативни менюта: преглежда ежедневния обмен (Одобрени / Спешни / Блокирани списъци и входящ банков файл) и обслужва NFC чекиране (13.56 MHz / 125 kHz) със снимка и лицева карта на работника.',
    forbiddenSummary:
      'Без достъп до складови, строителни и ПТО модули — само банков обмен и RFID чекиране.',
  },
};

/** Exact 73 functional items from v.2-Arteks_ERP_Final_Blue_Design.html (ТЗ v7.1) */
export const ERP_SPEC_ITEMS: SpecItem[] = [
  { code: '1.1', module: 1, title: 'Нива на достъп и Интерфейс', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.2', module: 1, title: 'Потребителски картон, Снимка на лице и NFC чипове', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.3', module: 1, title: 'GPS Геозона, Офлайн режим и Управление на таблети (MDM)', rolesText: 'Автоматично (Таблет)', stage: 'a', priority: 'Must' },
  { code: '1.4', module: 1, title: 'Приемане на доставка по Очаквана поръчка или Без поръчка', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.5', module: 1, title: 'Камера на живо, Защита от галерия и Двоен часовник (Офлайн/Сървър)', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.6', module: 1, title: 'Потвърждаване на количества по поръчка (Бърз режим и Преброяване)', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.7', module: 1, title: 'Въпрос за щета и Протокол за рекламация на рампа', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.8', module: 1, title: 'Опростено Приемане на доставка', rolesText: 'Автоматично (Система)', stage: 'a', priority: 'Must' },
  { code: '1.9', module: 1, title: 'Изписване, Връщане и Отворени ролки/макари без етикетен принтер', rolesText: 'Техн. ръководител / Отговорник склад', stage: 'a', priority: 'Must' },
  { code: '1.10', module: 1, title: 'Изписване, Трансфер и Брак на терен', rolesText: 'Отговорник склад -> Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.11', module: 1, title: 'Гъвкав Мек / Твърд режим на лимитите и Класификация на отклоненията', rolesText: 'Техн. ръководител / Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '1.12', module: 1, title: 'Поименно зачисляване към бригада с NFC чип, Снимка на лице и Подпис', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '1.13', module: 1, title: 'Протоколиране на брак и Частично изписване от ролка/пале', rolesText: 'Технически ръководител', stage: 'a', priority: 'Must' },
  { code: '1.14', module: 1, title: 'Връщане към доставчик и Амбалаж с депозит', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Should' },
  { code: '1.15', module: 1, title: 'Фото-контрол при извозване на контейнери със строителен боклук', rolesText: 'Отговорник склад / Техн. ръководител / ПТО', stage: 'b', priority: 'Could' },
  { code: '1.16', module: 1, title: 'Контролирано Сторно и Корекция на грешна операция без изтриване', rolesText: 'Домакин / Оператор офис / Ръководител ОКД', stage: 'a', priority: 'Must' },

  { code: '2.1', module: 2, title: 'Двуфазно заприхождаване в офис', rolesText: 'Оператор офис', stage: 'a', priority: 'Must' },
  { code: '2.2', module: 2, title: 'AI разчитане на фактури по редове и Разпределяне за 3-4 обекта', rolesText: 'Оператор офис / Баер в ПТО / ОКД', stage: 'b', priority: 'Should' },
  { code: '2.3', module: 2, title: 'Мапинг речник на доставчици', rolesText: 'Оператор офис', stage: 'a', priority: 'Must' },
  { code: '2.4', module: 2, title: 'Сертификати за качество към партида', rolesText: 'Оператор офис', stage: 'a', priority: 'Could' },
  { code: '2.5', module: 2, title: 'Автоматизирано известие за рекламация и Задържане на плащане', rolesText: 'Ръководител ОКД / Оператор офис', stage: 'a', priority: 'Must' },
  { code: '2.6', module: 2, title: 'Двойна мерна единица и Разпадане на ролки/палета (Рецепта)', rolesText: 'Оператор офис / Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '2.7', module: 2, title: 'Гъвкави Лимити по обект (Импорт на КСС / РЗП норма) + Опция AI', rolesText: 'Ръководител ОКД / Оператор офис', stage: 'a', priority: 'Must' },
  { code: '2.8', module: 2, title: 'Светофар на лимитите и Известия', rolesText: 'Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '2.9', module: 2, title: 'Вътрешна борса за остатъци („Свободен буфер“)', rolesText: 'Теренен инспектор ОКД / Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '2.10', module: 2, title: 'Управление на актуалните ревизии на проектните чертежи', rolesText: 'Архитектура / ПТО / Техн. ръководител', stage: 'a', priority: 'Should' },
  { code: '2.11', module: 2, title: 'Пълна история на движението на всяка стока (Картон на движението)', rolesText: 'Ръководител ОКД / ПТО Баери / Оператор', stage: 'a', priority: 'Must' },
  { code: '2.12', module: 2, title: 'Автоматична Тройна сверка (Поръчка = Приемане = Фактура)', rolesText: 'Автоматично (Система) / Оператор офис / ОКД', stage: 'a', priority: 'Must' },
  { code: '2.13', module: 2, title: 'Автоматично остойностяване на КСС по обекти (Каталог, Рамкови договори и Оферти)', rolesText: 'Ръководител ОКД / Изп. директор / Баери ПТО', stage: 'a', priority: 'Must' },

  { code: '3.1', module: 3, title: 'Номенклатурен картон и Каталог: Стока за влагане (крепежи, кабели, бетон, арматура) срещу ДМА + Отговорен Баер', rolesText: 'Ръководител ОКД / ПТО Баери / Оператор офис / ПТО', stage: 'a', priority: 'Must' },
  { code: '3.2', module: 3, title: 'Заявки от терен, Ръчно търсене/заявяване от Номенклатура и Електронни поръчки по Баери в ПТО', rolesText: 'Техн. ръководител / Баер в ПТО / ОКД', stage: 'a', priority: 'Must' },
  { code: '3.3', module: 3, title: 'Консолидиране на заявки и Контрол на покупки в брой', rolesText: 'Оператор офис / Ръководител ОКД', stage: 'b', priority: 'Should' },
  { code: '3.4', module: 3, title: 'Закрити оферти, Ценови радар, пълна аналитика на ретро-бонуси и Рейтинг на доставчици', rolesText: 'Ръководител ОКД / Баери в ПТО', stage: 'c', priority: 'Could' },
  { code: '3.5', module: 3, title: 'Автоматична проверка на наличности в ЦС/Буфер и Консолидиране на малки заявки', rolesText: 'Баери в ПТО / Началник ЦС / ОКД', stage: 'a', priority: 'Must' },
  { code: '3.6', module: 3, title: 'Офертен трезор, минимален регистър на активни рамкови договори, блокиране над праг и ценова аларма', rolesText: 'Баери в ПТО / Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '3.7', module: 3, title: 'Ежедневен банков файл от Счетоводството, AI сдвояване на плащания и Имейл списъци', rolesText: 'Оператор офис / Баери в ПТО / ОКД (Автоматичен обмен със Счетоводство)', stage: 'a', priority: 'Must' },

  { code: '4.1', module: 4, title: 'Досие на ДМА (Машина), Гаранционна карта и История на движението', rolesText: 'Баер Машини (ПТО) / Отговорник склад / ОКД', stage: 'a', priority: 'Must' },
  { code: '4.2', module: 4, title: 'Зачисляване с QR + NFC чип и Визуализация на човека на екрана', rolesText: 'Отговорник склад / Техн. ръководител', stage: 'a', priority: 'Must' },
  { code: '4.3', module: 4, title: 'Сервизна история на машините, Гаранционна аларма и Рентабилност', rolesText: 'Баер Машини (ПТО) / Техн. ръководител / ОКД', stage: 'a', priority: 'Should' },
  { code: '4.4', module: 4, title: 'Кофражен баланс и Скелета', rolesText: 'Теренен инспектор ОКД / Оператор офис', stage: 'c', priority: 'Should' },

  { code: '5.1', module: 5, title: 'Опция: Тройна верификация на Бетон', rolesText: 'ПТО -> Техн. ръководител -> ОКД', stage: 'c', priority: 'Could' },
  { code: '5.2', module: 5, title: 'Опция: Лабораторни проби на Бетона (7 и 28 ден)', rolesText: 'Техн. ръководител / Оператор офис', stage: 'c', priority: 'Could' },
  { code: '5.3', module: 5, title: 'Баланс на Арматурата и Калкулатор на Скрап', rolesText: 'ПТО -> Оператор офис -> ОКД', stage: 'c', priority: 'Should' },
  { code: '5.4', module: 5, title: 'Протокол за извозване на Скрап (1А: Снимки и Кантарна бележка; 1Б: + GPS следене)', rolesText: 'Отговорник склад / Техн. ръководител / Оператор офис', stage: 'a', priority: 'Must' },

  { code: '6.1', module: 6, title: 'ANPR Камери за номера и Птичи поглед', rolesText: 'Автоматично (AI Камери)', stage: 'c', priority: 'Should' },
  { code: '6.2', module: 6, title: 'Видео-верификация на рампата', rolesText: 'Автоматично (AI) -> Ръководител ОКД', stage: 'c', priority: 'Could' },

  { code: '7.1', module: 7, title: 'GPS проследяване до наши обекти и партньорски бази', rolesText: 'Автоматично (GPS) -> Ръководител ОКД', stage: 'b', priority: 'Should' },
  { code: '7.2', module: 7, title: 'GPS верификация при вътрешна доставка', rolesText: 'Автоматично (GPS + Таблет)', stage: 'c', priority: 'Could' },
  { code: '7.3', module: 7, title: 'Земни маси и Наета механизация (Моточасове)', rolesText: 'Техн. ръководител / Теренен инспектор ОКД', stage: 'c', priority: 'Could' },
  { code: '7.4', module: 7, title: 'Гориво и Пътни листове (Опционален вътрешен модул)', rolesText: 'Опционален модул (Вкл./Изкл.)', stage: 'c', priority: 'Could' },

  { code: '8.1', module: 8, title: 'Партида на подизпълнител, Удръжки и Баланс вложено срещу актувано (Импорт на Акт 19 в 1А)', rolesText: 'Оператор офис / Ръководител ОКД', stage: 'a', priority: 'Must' },
  { code: '8.2', module: 8, title: 'Бутон „Преправка / Щета от бригада“', rolesText: 'Технически ръководител', stage: 'c', priority: 'Should' },
  { code: '8.3', module: 8, title: 'Неблокираща проверка на завършен етап и Математически лимит на Акт 19', rolesText: 'Техн. ръководител -> Ръководител ОКД', stage: 'c', priority: 'Should' },
  { code: '8.4', module: 8, title: 'Интеграция и Масов импорт на чипове за достъп (Проверка 13.56 MHz / 125 kHz)', rolesText: 'Автоматично (Магнитни карти)', stage: 'b', priority: 'Should' },
  { code: '8.5', module: 8, title: 'Предварително одобрение на Непредвидени СМР', rolesText: 'Техн. ръководител / Ръководител ОКД', stage: 'c', priority: 'Should' },
  { code: '8.6', module: 8, title: 'Договори с подизпълнители и Финансова защита по Акт 19 (Аванси и Гаранционни удръжки)', rolesText: 'ПТО / Баери в ПТО / Оператор офис / ОКД', stage: 'c', priority: 'Should' },
  { code: '8.7', module: 8, title: 'Документален щит по ЗУТ (Акт 7, 12, 14, 15)', rolesText: 'ПТО / Ръководител ОКД', stage: 'c', priority: 'Should' },

  { code: '9.1', module: 9, title: 'Паспорт на имот и Блокиране на стандартен материал', rolesText: 'ПТО / Оператор офис', stage: 'c', priority: 'Could' },

  { code: '10.1', module: 10, title: 'Глобални настройки, Системен журнал на промените и Нотификации', rolesText: 'Ръководител ОКД (Админ) / Изпълнителен директор', stage: 'a', priority: 'Must' },
  { code: '10.2', module: 10, title: 'Управленско табло и Сутрешен AI Брифинг', rolesText: 'Ръководител ОКД', stage: 'c', priority: 'Could' },
  { code: '10.3', module: 10, title: 'Модул за Теренна инспекция и Оперативен чеклист по обекти (ОКД)', rolesText: 'Ръководител ОКД / Теренен инспектор ОКД', stage: 'a', priority: 'Must' },
  { code: '10.4', module: 10, title: 'Частична инвентаризация по ABC анализ на таблета (Независимо преброяване)', rolesText: 'Теренен инспектор ОКД / Оператор офис', stage: 'a', priority: 'Must' },
  { code: '10.5', module: 10, title: 'Център за Масов Импорт и Експорт на данни (Excel / CSV шаблони)', rolesText: 'Ръководител ОКД / Оператор офис', stage: 'a', priority: 'Must' },

  { code: '11.1', module: 11, title: 'Моментална себестойност на обект с 1 клик и 360° справки', rolesText: 'Ръководител ОКД / Изп. Директор', stage: 'a', priority: 'Must' },
  { code: '11.2', module: 11, title: 'Сравнение на периоди и Подобрение на рентабилността по обекти', rolesText: 'Ръководител ОКД / Изп. Директор', stage: 'c', priority: 'Should' },
  { code: '11.3', module: 11, title: 'Отчет за оперативната активност и координация (Отдел ОКД)', rolesText: 'Ръководител ОКД / Изп. Директор', stage: 'c', priority: 'Should' },
  { code: '11.4', module: 11, title: 'Табло „Икономически ефект и Оптимизация на ресурсите“ (Реализирани икономии и Бюджетна превенция)', rolesText: 'Ръководител ОКД / Изп. Директор', stage: 'c', priority: 'Should' },
  { code: '11.5', module: 11, title: 'Индекс на оперативна ефективност (KPI) по Обекти и Подизпълнители', rolesText: 'Ръководител ОКД / Изп. Директор', stage: 'c', priority: 'Could' },

  { code: '12.1', module: 12, title: 'Импорт и управление на Линеен график по обекти', rolesText: 'ПТО / Ръководител ОКД', stage: 'c', priority: 'Should' },
  { code: '12.2', module: 12, title: 'Поетапно отключване на лимитите спрямо графика', rolesText: 'Автоматично (Система) / ОКД', stage: 'c', priority: 'Should' },
  { code: '12.3', module: 12, title: 'Прогнозен радар за доставки (14 дни преди етап)', rolesText: 'Снабдяване / Техн. ръководител / ОКД', stage: 'c', priority: 'Should' },
  { code: '12.4', module: 12, title: 'График за ротация на Кофраж и Скелета между обектите', rolesText: 'Техн. ръководител / Склад / ОКД', stage: 'c', priority: 'Could' },
  { code: '12.5', module: 12, title: 'Отчитане на закъснения по етапи (План срещу Реалност)', rolesText: 'Ръководител ОКД / ПТО', stage: 'c', priority: 'Could' },
];

export const EXTERNAL_INTEGRATION_CODES = new Set<string>([
  '1.3', // Physical MDM / offline native tablet GPS lock
  '1.5', // Hardware camera anti-gallery native enforcement
  '2.2', // Cloud AI Invoice OCR provider (demo parser implemented)
  '3.7', // Live bank API integration (CSV bank file import & matching implemented)
  '6.1', // Physical ANPR Gate cameras / VMS integration
  '6.2', // Physical NVR / RTSP Ramp Video streams
  '7.1', // External GPS telematics hardware feed
  '7.2', // GPS + hardware tablet internal delivery telemetry
  '8.4', // Physical 13.56 MHz / 125 kHz NFC card readers (CSV mass import implemented)
]);

/** Spec items verified across UI components, transactional ErpEngine, RBAC, and acceptance tests */
export const ENGINE_VERIFIED_CODES = new Set<string>([
  '1.1', '1.2', '1.4', '1.6', '1.7', '1.8', '1.9', '1.10', '1.11', '1.12', '1.13', '1.14', '1.15', '1.16',
  '2.1', '2.3', '2.4', '2.5', '2.6', '2.7', '2.8', '2.9', '2.10', '2.11', '2.12', '2.13',
  '3.1', '3.2', '3.3', '3.4', '3.5', '3.6',
  '4.1', '4.2', '4.3', '4.4',
  '5.1', '5.2', '5.3', '5.4',
  '7.3', '7.4',
  '8.1', '8.2', '8.3', '8.5', '8.6', '8.7',
  '9.1',
  '10.1', '10.2', '10.3', '10.4', '10.5',
  '11.1', '11.2', '11.3', '11.4', '11.5',
  '12.1', '12.2', '12.3', '12.4', '12.5',
]);

export const ERP_NFR_ITEMS: NfrItem[] = [
  {
    code: 'NFR-1',
    category: 'Архитектура и Облак',
    title: 'Облачна веб платформа и офлайн мобилен режим',
    requirement: 'Multi-tenant облачна архитектура с локален офлайн буфер на обектовите таблети (до 20 операции без мрежа).',
    verification: 'Тест 20 офлайн операции + 99.5% SLA',
    owner: 'Системен архитект / Инфраструктура',
  },
  {
    code: 'NFR-2',
    category: 'Сигурност и Достъп',
    title: 'RBAC, 2FA, TLS 1.3 и неизтриваем одитен журнал',
    requirement: 'Криптиран достъп с JWT/сесии, двуфакторна автентикация за Админ и пълен одитен журнал видим само за четене за Изп. директор.',
    verification: '100% логнати мутации · 0 изтривания',
    owner: 'Ръководител ОКД (Админ)',
  },
  {
    code: 'NFR-3',
    category: 'Производителност',
    title: 'Бързодействие на критични операции',
    requirement: 'Сканиране на рампа < 2 сек; зареждане на разделен екран < 3 сек; себестойност с 1 клик < 5 сек.',
    verification: '< 2 сек. рампа · < 5 сек. себестойност',
    owner: 'Frontend & Firestore екип',
  },
  {
    code: 'NFR-4',
    category: 'Интеграции (API)',
    title: 'Банков обмен, RFID USB-C, GPS, VMS и Cloud OCR',
    requirement: 'Отворени адаптери за CSV/MT940 банкови файлове, HID 13.56 MHz / 125 kHz четци, GPS телеметрия и NVR камери.',
    verification: 'Ежедневен банков пакет 17:00',
    owner: 'Интеграционен инженер',
  },
  {
    code: 'NFR-5',
    category: 'AI & Точност',
    title: 'AI OCR точност на фактури ≥ 92% и Проследяване на увереността',
    requirement: 'Автоматично разчитане на артикул, к-во и цена с измерване на реалната точност спрямо човешки корекции.',
    verification: '≥ 92% OCR / Мапинг точност',
    owner: 'Оператор офис / ОКД',
  },
  {
    code: 'NFR-6',
    category: 'Одит и Съхранение',
    title: 'Минимален 7-годишен архив на първични документи и снимки',
    requirement: 'Всички приходно-разходни документи, снимки от рампа, договори и одит логове се пазят минимум 7 години.',
    verification: '7 год. архив + GPS/EXIF метаданни',
    owner: 'Системен архитект / ОКД',
  },
  {
    code: 'NFR-7',
    category: 'Мобилност и Потребителско изживяване',
    title: 'Таблетен терминален интерфейс и превключване Мек / Твърд контрол',
    requirement: 'Едър терминален интерфейс за домакини с големи бутони и централно Мек -> Твърд превключване от ОКД без обновяване.',
    verification: '3 бутона на таблета · Незабавен Мек/Твърд режим',
    owner: 'Ръководител ОКД / Дизайн',
  },
  {
    code: 'NFR-8',
    category: 'Съвместимост на данни',
    title: 'Excel/CSV масов импорт и експорт на 4 шаблона + Акт 19',
    requirement: 'Валидатор преди запис за Номенклатура/КСС, Контрагенти, ДМА и Персонал/Чипове плюс Акт 19.',
    verification: '4 Excel шаблона + Протоколи',
    owner: 'Оператор офис / ПТО',
  },
  {
    code: 'NFR-9',
    category: 'Етапно внедряване',
    title: 'Етап 1А (41 позиции), Етап 1Б (5 позиции), Етап 2 (26 позиции)',
    requirement: 'Поетапно пускане в експлоатация с 38 Задължителни (вкл. т. 2.13) и 35 Препоръчителни/Опционални точки в общ обхват 73 позиции.',
    verification: '42 + 5 + 26 = 73 позиции',
    owner: 'Изп. директор / ОКД',
  },
  {
    code: 'NFR-10',
    category: 'Обучение и Приемане',
    title: 'Договорно приемане по Тест пакет 1–11 и обучение на 10 роли',
    requirement: 'Задължително преминаване на автоматизирани и полеви сценарии с реални обекти и персонал.',
    verification: '100% преминати Тест сценарии',
    owner: 'Ръководител ОКД / Артекс',
  },
];

export function createInitialSpecProgress(): Record<string, SpecProgressRecord> {
  const map: Record<string, SpecProgressRecord> = {};
  const now = '2026-11-13T14:30:00Z';
  for (const item of ERP_SPEC_ITEMS) {
    if (EXTERNAL_INTEGRATION_CODES.has(item.code)) {
      map[item.code] = {
        code: item.code,
        status: 'external_integration',
        notes: 'Реализиран интерактивен демо поток; продукционната интеграция изисква външен хардуер / API доставчик.',
        updatedAt: now,
      };
    } else if (ENGINE_VERIFIED_CODES.has(item.code)) {
      map[item.code] = {
        code: item.code,
        status: 'done',
        notes: 'Верифицирано в транзакционния ErpEngine, RBAC и автоматизираните приемочни тестове (Тест 1–11).',
        verifiedBy: 'Автоматизиран тест пакет',
        updatedAt: now,
      };
    } else {
      map[item.code] = {
        code: item.code,
        status: 'in_progress',
        notes: 'Бизнес моделът е готов; подлежи на UI сглобяване и финална екранна проверка.',
        updatedAt: now,
      };
    }
  }
  return map;
}

export const SCREEN_LABELS = {
  // Начало (фиксирана горна зона)
  home: 'Табло',
  adm_approvals: 'Одобрения',

  // 1. Строителство
  nom_sites: 'Обекти и нива',
  wh_kss: 'КСС и лимити',
  sch_timeline: 'Линеен график',
  sub_act19: 'Акт 19 и подизпълнители',
  sub_contracts: 'Договори с подизпълнители',
  sub_rework: 'Непредвидени СМР',
  vip_main: 'Клиентски промени',
  wh_drawings: 'Чертежи и ревизии',
  con_concrete: 'Бетон, арматура и отпадъци',
  con_rebar: 'Арматура и скрап',

  // 2. Снабдяване
  proc_requests: 'Заявки',
  proc_tenders: 'Оферти и договори',
  proc_frameworks: 'Рамкови договори',
  proc_orders: 'Поръчки',
  ramp_claims: 'Рекламации към доставчици',

  // 3. Склад
  rep_stock: 'Наличности и буфер',
  rep_ledger: 'Картон на артикул',
  ramp_live: 'Приемане на доставки',
  ramp_issues: 'Изписване',
  ramp_transfers: 'Трансфери и връщания',
  ramp_open_rolls: 'Отворени ролки и буфер',
  ramp_scrap: 'Брак и скрап',
  adm_abc: 'Инвентаризации',

  // 4. Техника и активи
  dma_assets: 'ДМА и машини',
  dma_formwork: 'Кофраж и оборот',
  gps_map: 'Автопарк и GPS',
  gps_mech: 'Моточасове и GPS',

  // 5. Финанси
  wh_invoices: 'Фактури и заприхождаване',
  wh_receipts: 'Заприхождаване в офис',
  rep_threeway: 'Тройна сверка',
  proc_bank: 'Банков файл и плащания',
  kpi_cost: 'Себестойност по обекти',

  // 6. Контрол
  adm_limits: 'Аларми и отклонения',
  adm_inspections: 'Ревизии на обекти',
  cam_anpr: 'Периметър и камери',
  kpi_effect: 'Аналитика и KPI',
  kpi_profit: 'Рентабилност',
  kpi_okd: 'Активност на ОКД',
  rep_subcontractors: 'Баланс подизпълнители',
  adm_audit: 'Журнал на промените',

  // 7. Справочници
  nom_catalog: 'Номенклатури',
  nom_partners: 'Контрагенти',
  nom_staff: 'Персонал и NFC чипове',
  adm_import: 'Импорт и шаблони',

  // 8. Администрация
  adm_roles: 'Потребители и роли',
  adm_settings: 'Настройки',
} as const;

export type ErpValidSubTabId = keyof typeof SCREEN_LABELS;
export type ErpValidTargetTab = ErpValidSubTabId | 'matrix';
export type ErpValidMenuId =
  | ErpValidSubTabId
  | 'group_offers_contracts'
  | 'group_receipts_invoices'
  | 'group_concrete_rebar'
  | 'group_subcontractors'
  | 'group_vip_drawings'
  | 'group_threeway_bank'
  | 'group_analytics'
  | 'group_fleet_cameras'
  | 'group_admin_control';

export const SHORT_LABELS: Record<string, string> = {
  ...SCREEN_LABELS,
};

export function shortLabel(val: string): string {
  return SHORT_LABELS[val] || val;
}

function flatNavItem(
  targetTab: ErpValidSubTabId,
  icon: string,
  refs: string | number,
  customLabel?: string
): MenuRootItem {
  return {
    label: customLabel || SCREEN_LABELS[targetTab],
    icon,
    refs,
    targetTab,
    children: [],
  };
}

function flatTabletButton(
  targetTab: ErpValidSubTabId,
  icon: string,
  refs: string | number,
  customLabel?: string
): MenuRootItem {
  return {
    label: customLabel || SCREEN_LABELS[targetTab],
    icon,
    refs,
    targetTab,
    children: [],
  };
}

export const ERP_SIDEBAR_SECTIONS = [
  'Строителство',
  'Снабдяване',
  'Склад',
  'Техника и активи',
  'Финанси',
  'Контрол',
  'Справочници',
  'Администрация',
] as const;

export type ErpSidebarSection = (typeof ERP_SIDEBAR_SECTIONS)[number];

export const ERP_SECTION_ZONE: Record<ErpSidebarSection, string> = {
  'Строителство': 'ОПЕРАТИВНИ ПРОЦЕСИ',
  'Снабдяване': 'ОПЕРАТИВНИ ПРОЦЕСИ',
  'Склад': 'ОПЕРАТИВНИ ПРОЦЕСИ',
  'Техника и активи': 'ОПЕРАТИВНИ ПРОЦЕСИ',
  'Финанси': 'ОПЕРАТИВНИ ПРОЦЕСИ',
  'Контрол': 'УПРАВЛЕНИЕ И КОНТРОЛ',
  'Справочници': 'СИСТЕМА',
  'Администрация': 'СИСТЕМА',
};

export const MENU_BY_ROLE: Record<RoleId, MenuEntry[]> = {
  okd: [
    flatNavItem('home', 'home', '10.2'),
    flatNavItem('adm_approvals', 'check', '1.16'),

    'Строителство',
    flatNavItem('nom_sites', 'pin', '1.1-1.3'),
    flatNavItem('wh_kss', 'layers', '1.11,2.7,2.8,2.13'),
    flatNavItem('sch_timeline', 'cal', '12.1-12.5'),
    flatNavItem('sub_act19', 'people', '8.1-8.7'),
    flatNavItem('vip_main', 'star', '9.1'),
    flatNavItem('wh_drawings', 'grid', '2.10'),
    flatNavItem('con_concrete', 'layers', '5.1-5.4'),

    'Снабдяване',
    flatNavItem('proc_requests', 'clipboard', '3.2,3.3'),
    flatNavItem('proc_tenders', 'doc', '3.4,3.6'),
    flatNavItem('proc_orders', 'cart', '3.5'),
    flatNavItem('ramp_claims', 'alert', '1.7,2.5'),

    'Склад',
    flatNavItem('rep_stock', 'box', '2.6,2.9,2.11'),
    flatNavItem('ramp_live', 'upload', '1.4-1.8'),
    flatNavItem('ramp_issues', 'people', '1.9,1.12'),
    flatNavItem('ramp_transfers', 'arrow', '1.10,1.14,1.15'),
    flatNavItem('ramp_scrap', 'alert', '1.13,1.16'),
    flatNavItem('adm_abc', 'search', '10.4'),

    'Техника и активи',
    flatNavItem('dma_assets', 'gear', '4.1-4.3'),
    flatNavItem('dma_formwork', 'layers', '4.4,12.4'),
    flatNavItem('gps_map', 'pin', '7.1-7.4'),

    'Финанси',
    flatNavItem('wh_invoices', 'inbox', '2.1-2.4,2.6'),
    flatNavItem('rep_threeway', 'shield', '2.12'),
    flatNavItem('proc_bank', 'bank', '3.7'),
    flatNavItem('kpi_cost', 'chart', '11.1,2.13'),

    'Контрол',
    flatNavItem('adm_limits', 'bell', '1.11,2.8'),
    flatNavItem('adm_inspections', 'shield', '10.3'),
    flatNavItem('cam_anpr', 'cam', '6.1,6.2'),
    flatNavItem('kpi_effect', 'trend', '11.2-11.5'),
    flatNavItem('adm_audit', 'clipboard', '10.1'),

    'Справочници',
    flatNavItem('nom_catalog', 'grid', '3.1'),
    flatNavItem('nom_partners', 'people', '2.3,3.6'),
    flatNavItem('nom_staff', 'tablet', '1.2,8.4'),
    flatNavItem('adm_import', 'monitor', '10.5'),

    'Администрация',
    flatNavItem('adm_roles', 'shield', '1.1,10.1'),
    flatNavItem('adm_settings', 'gear', '10.1'),
  ],

  ceo: [
    flatNavItem('home', 'home', '10.2'),
    flatNavItem('adm_approvals', 'check', '2.12'),

    'Строителство',
    flatNavItem('nom_sites', 'pin', '2.7,3.5'),
    flatNavItem('wh_kss', 'layers', '2.7,2.8'),
    flatNavItem('sch_timeline', 'cal', '12.1-12.5'),
    flatNavItem('sub_act19', 'people', '8.1-8.7'),
    flatNavItem('vip_main', 'star', '9.1'),
    flatNavItem('wh_drawings', 'grid', '2.10'),
    flatNavItem('con_concrete', 'layers', '5.1-5.4'),

    'Финанси',
    flatNavItem('kpi_cost', 'chart', '11.1,2.13'),

    'Контрол',
    flatNavItem('adm_limits', 'bell', '1.11,2.8'),
    flatNavItem('kpi_effect', 'trend', '11.2-11.5'),
    flatNavItem('adm_audit', 'clipboard', '10.1'),
  ],

  operator: [
    flatNavItem('home', 'home', 'home'),

    'Финанси',
    flatNavItem('wh_invoices', 'inbox', '2.1-2.4,2.6'),
    flatNavItem('rep_threeway', 'shield', '2.12'),
    flatNavItem('proc_bank', 'bank', '3.7'),

    'Справочници',
    flatNavItem('nom_catalog', 'grid', '3.1,2.6'),
    flatNavItem('nom_partners', 'people', '2.3,3.6'),
    flatNavItem('adm_import', 'monitor', '10.5'),
  ],

  buyer: [
    flatNavItem('home', 'home', 'home'),
    flatNavItem('adm_approvals', 'check', '2.12,3.6'),

    'Снабдяване',
    flatNavItem('proc_requests', 'clipboard', '3.2,3.3'),
    flatNavItem('proc_tenders', 'doc', '3.4,3.6'),
    flatNavItem('proc_orders', 'cart', '3.5'),
    flatNavItem('ramp_claims', 'alert', '1.7,2.5'),

    'Склад',
    flatNavItem('rep_stock', 'box', '2.6,2.9,3.5'),

    'Строителство',
    flatNavItem('sch_timeline', 'cal', '12.1-12.5'),

    'Финанси',
    flatNavItem('rep_threeway', 'shield', '2.12'),

    'Справочници',
    flatNavItem('nom_catalog', 'grid', '3.1,4.1'),
    flatNavItem('nom_partners', 'people', '2.3,3.6'),
  ],

  tpo: [
    flatNavItem('home', 'home', 'home'),

    'Строителство',
    flatNavItem('nom_sites', 'pin', '2.7'),
    flatNavItem('wh_kss', 'layers', '2.7,2.13'),
    flatNavItem('sch_timeline', 'cal', '12.1-12.5'),
    flatNavItem('vip_main', 'star', '9.1'),
    flatNavItem('wh_drawings', 'grid', '2.10'),

    'Справочници',
    flatNavItem('nom_catalog', 'grid', '3.1,5.1'),
  ],

  cs: [
    flatNavItem('home', 'home', 'home'),

    'Снабдяване',
    flatNavItem('ramp_claims', 'alert', '1.7,2.5'),

    'Склад',
    flatNavItem('rep_stock', 'box', '2.6,2.9'),
    flatNavItem('ramp_live', 'upload', '1.3-1.8'),
    flatNavItem('ramp_issues', 'people', '1.9,1.12'),
    flatNavItem('ramp_transfers', 'arrow', '1.10,1.14,1.15'),
    flatNavItem('ramp_scrap', 'alert', '1.13,1.16'),
    flatNavItem('adm_abc', 'search', '10.4'),

    'Техника и активи',
    flatNavItem('dma_formwork', 'layers', '4.4,12.4'),
  ],

  storekeeper: [
    flatTabletButton('home', 'tablet', 'home', 'Табло'),
    flatTabletButton('ramp_live', 'upload', '1.3-1.8', 'Приемане'),
    flatTabletButton('ramp_issues', 'people', '1.2,1.11-1.12,4.1-4.2', 'Изписване'),
    flatTabletButton('ramp_transfers', 'arrow', '1.9-1.10,1.14-1.15', 'Трансфер / извозване'),
  ],

  site_manager: [
    flatNavItem('home', 'home', 'home'),
    flatNavItem('adm_approvals', 'check', '1.10,8.3'),

    'Строителство',
    flatNavItem('nom_sites', 'pin', '1.1-1.3'),
    flatNavItem('wh_kss', 'layers', '1.11,2.7'),
    flatNavItem('sch_timeline', 'cal', '12.3-12.5'),
    flatNavItem('sub_act19', 'people', '8.2-8.5'),
    flatNavItem('vip_main', 'star', '9.1'),
    flatNavItem('wh_drawings', 'grid', '2.10'),
    flatNavItem('con_concrete', 'layers', '5.1-5.4'),

    'Снабдяване',
    flatNavItem('proc_requests', 'clipboard', '3.2'),

    'Склад',
    flatNavItem('rep_stock', 'box', '2.9'),
    flatNavItem('ramp_live', 'upload', '1.4-1.8'),
    flatNavItem('ramp_issues', 'people', '1.9-1.13'),
  ],

  inspector: [
    flatNavItem('home', 'home', 'home'),
    flatNavItem('adm_approvals', 'check', '10.3'),

    'Склад',
    flatNavItem('rep_stock', 'box', '2.9,2.11'),
    flatNavItem('adm_abc', 'search', '10.4'),

    'Техника и активи',
    flatNavItem('dma_assets', 'gear', '4.1-4.3'),
    flatNavItem('dma_formwork', 'layers', '4.4,12.4'),
    flatNavItem('gps_map', 'pin', '7.1-7.4'),

    'Контрол',
    flatNavItem('adm_limits', 'bell', '1.11,2.8'),
    flatNavItem('adm_inspections', 'shield', '10.3'),
    flatNavItem('cam_anpr', 'cam', '6.1,6.2'),
  ],

  accounting: [
    flatNavItem('home', 'home', 'home'),

    'Финанси',
    flatNavItem('wh_invoices', 'inbox', '2.1,2.12'),
    flatNavItem('proc_bank', 'bank', '3.7'),
  ],
};

export function refsToItems(refs: string | number): SpecItem[] {
  if (!refs || refs === 'home' || refs === 0) return [];
  return String(refs)
    .split(',')
    .flatMap((part) => {
      const [a, b] = part.trim().split('-');
      const ia = ERP_SPEC_ITEMS.findIndex((x) => x.code === a.trim());
      if (ia < 0) return [];
      const ibRaw = b ? ERP_SPEC_ITEMS.findIndex((x) => x.code === b.trim()) : ia;
      const ib = ibRaw < ia ? ia : ibRaw;
      return ERP_SPEC_ITEMS.slice(ia, ib + 1);
    });
}

export function getPendingApprovalEntities(
  state: ErpStateSnapshot,
  selectedSiteId = 'all'
) {
  const pendingStornos = state.stockMovements.filter(
    (m) =>
      m.type === 'storno' &&
      m.stornoStatus === 'pending_approval' &&
      matchesErpScope(selectedSiteId, m.siteId, m.warehouseId)
  );
  const pendingMismatchInvoices = state.invoices.filter(
    (i) =>
      !i.archived &&
      i.threeWayMatch.status === 'mismatch_hold' &&
      i.approvalStatus !== 'rejected' &&
      (selectedSiteId === 'all' ||
        i.siteAllocations?.some((a) => matchesErpScope(selectedSiteId, a.siteId)))
  );
  const pendingClaims = state.claims.filter(
    (c) =>
      c.status === 'pending' &&
      matchesErpScope(selectedSiteId, c.siteId, c.warehouseId)
  );
  const pendingAct19 = state.act19List.filter(
    (a) =>
      a.status === 'for_approval' &&
      matchesErpScope(selectedSiteId, a.siteId)
  );
  const pendingVipChanges = state.vipChanges.filter(
    (v) =>
      v.status === 'for_approval' &&
      matchesErpScope(selectedSiteId, v.siteId)
  );
  const total =
    pendingStornos.length +
    pendingMismatchInvoices.length +
    pendingClaims.length +
    pendingAct19.length +
    pendingVipChanges.length;

  return {
    pendingStornos,
    pendingMismatchInvoices,
    pendingClaims,
    pendingAct19,
    pendingVipChanges,
    total,
  };
}

export function computeSubItemBadge(
  targetTab: string | undefined,
  state: ErpStateSnapshot,
  selectedSiteId = 'all'
): { count: number; alert: boolean } {
  if (!targetTab) return { count: 0, alert: false };

  // Strict Badge Discipline: badges appear ONLY on the 9 actionable operational screens
  switch (targetTab) {
    case 'adm_approvals': {
      const {
        pendingStornos,
        pendingMismatchInvoices,
        pendingClaims,
        pendingAct19,
        total,
      } = getPendingApprovalEntities(state, selectedSiteId);
      return {
        count: total,
        alert:
          pendingStornos.length > 0 ||
          pendingMismatchInvoices.length > 0 ||
          pendingClaims.length > 0 ||
          pendingAct19.length > 0,
      };
    }
    case 'sch_timeline': {
      const count = state.scheduleStages.filter(
        (s) => s.delayDays > 0 && matchesErpScope(selectedSiteId, s.siteId)
      ).length;
      return { count, alert: count > 0 };
    }
    case 'sub_act19': {
      const count = state.act19List.filter(
        (a) =>
          (a.status === 'for_approval' || a.status === 'checking') &&
          matchesErpScope(selectedSiteId, a.siteId)
      ).length;
      return { count, alert: false };
    }
    case 'proc_requests': {
      const count = state.requests.filter(
        (r) =>
          !r.archived &&
          r.status === 'new' &&
          matchesErpScope(selectedSiteId, r.siteId)
      ).length;
      return { count, alert: false };
    }
    case 'ramp_claims': {
      const count = state.claims.filter(
        (c) =>
          c.status === 'pending' &&
          c.subMode !== 'scrap' &&
          !c.code.startsWith('БРК-') &&
          c.kind === 'supplier_claim' &&
          matchesErpScope(selectedSiteId, c.siteId, c.warehouseId)
      ).length;
      return { count, alert: count > 0 };
    }
    case 'ramp_live': {
      const count = state.deliveries.filter(
        (d) =>
          (d.status === 'draft_ramp' || d.status === 'pending_office') &&
          matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
      ).length;
      return { count, alert: false };
    }
    case 'wh_invoices': {
      const drafts = state.deliveries.filter(
        (d) =>
          (d.status === 'draft_ramp' || d.status === 'pending_office') &&
          matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
      ).length;
      const unmatched = state.invoices.filter(
        (i) =>
          !i.archived &&
          i.threeWayMatch.status !== 'matched' &&
          (selectedSiteId === 'all' ||
            i.siteAllocations?.some((a) => matchesErpScope(selectedSiteId, a.siteId)))
      ).length;
      return { count: drafts + unmatched, alert: unmatched > 0 };
    }
    case 'rep_threeway': {
      const count = state.invoices.filter(
        (i) =>
          !i.archived &&
          i.threeWayMatch.status !== 'matched' &&
          (selectedSiteId === 'all' ||
            i.siteAllocations?.some((a) => matchesErpScope(selectedSiteId, a.siteId)))
      ).length;
      return { count, alert: count > 0 };
    }
    case 'adm_limits': {
      const count = state.notifications.filter(
        (n) =>
          !n.resolved &&
          (n.tone === 'red' || n.tone === 'amber') &&
          (selectedSiteId === 'all' || !n.siteId || matchesErpScope(selectedSiteId, n.siteId))
      ).length;
      return { count, alert: count > 0 };
    }
    default:
      return { count: 0, alert: false };
  }
}

export function computeRootMenuBadge(
  entry: MenuRootItem,
  state: ErpStateSnapshot,
  selectedSiteId = 'all'
): { count: number; alert: boolean } {
  if (entry.children.length === 0) {
    return computeSubItemBadge(entry.targetTab, state, selectedSiteId);
  }
  let sum = 0;
  let hasAlert = false;
  for (const ch of entry.children) {
    const res = computeSubItemBadge(ch.targetTab, state, selectedSiteId);
    sum += res.count;
    if (res.alert) hasAlert = true;
  }
  return { count: sum, alert: hasAlert };
}

/** Shared global scope matcher handling 'all', 'WH-CS' (Централен склад), and individual site IDs */
export function matchesErpScope(
  selectedSiteId: string,
  itemSiteId?: string,
  itemWarehouseId?: string
): boolean {
  if (selectedSiteId === 'all') return true;
  if (selectedSiteId === 'WH-CS') {
    if (itemWarehouseId !== undefined) return itemWarehouseId === 'WH-CS';
    return !itemSiteId;
  }
  return !itemSiteId ? false : itemSiteId === selectedSiteId;
}

/** Returns a valid construction siteId when selectedSiteId is 'all' or 'WH-CS' */
export function defaultSiteIdForScope(
  selectedSiteId: string,
  sites: Array<{ id: string; archived?: boolean }>
): string {
  if (selectedSiteId && selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS') {
    return selectedSiteId;
  }
  return sites.find((s) => !s.archived)?.id || 'SITE-AV01';
}

export function getRootModuleNumber(entry: MenuRootItem, childIdx = 0): ModuleNumber {
  let code: string | number = entry.refs;
  if (entry.children.length > 0) {
    const ch = entry.children[childIdx] || entry.children.find((x: MenuSubItem) => x.refs);
    code = ch?.refs || code;
  }
  if (!code || code === 'home') return 1;
  const match = String(code).match(/\d+/);
  const num = Number(match?.[0] || 1);
  if (num >= 1 && num <= 12) return num as ModuleNumber;
  return 1;
}

export const ICON_PATHS: Record<string, string> = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  inbox: '<path d="M4 4h16v16H4z"/><path d="M4 13h4l2 3h4l2-3h4"/>',
  doc: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 12h7M9 16h7"/>',
  bank: '<path d="m3 9 9-6 9 6M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18"/>',
  box: '<path d="m12 3 9 5-9 5-9-5z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l3 12h11l2-8H6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m0-14-2 2M7 17l-2 2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5M3 17l9 5 9-5"/>',
  cam: '<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13" r="3"/><path d="m7 7 1.5-3h7L17 7"/>',
  pin: '<path d="M12 22s7-6 7-12a7 7 0 1 0-14 0c0 6 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 6"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  shield: '<path d="m12 3 8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  chart: '<path d="M4 20V4M4 20h16M8 16v-5M13 16V8M18 16v-3"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  tablet: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4-4"/>',
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z"/><path d="M10 21h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  alert: '<path d="M10.3 3.9 2.5 17.4A1.8 1.8 0 0 0 4 20h16a1.8 1.8 0 0 0 1.5-2.6L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4m0 3h.01"/>',
  trend: '<path d="m3 17 6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9z"/><path d="M8 11h8M8 15h5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
};

const AUDIT_ACTION_BG_MAP: Record<string, string> = {
  CREATE_SITE: 'Създаване на обект',
  UPDATE_SITE_CONFIG: 'Настройка на обект',
  CREATE_DMA: 'Завеждане на ДМА / Машина',
  MOVE_DMA: 'Преместване на ДМА',
  SERVICE_DMA: 'Сервизно обслужване на ДМА',
  CREATE_REQUEST: 'Нова заявка от обект',
  CREATE_ORDER: 'Създаване на поръчка',
  CONFIRM_DELIVERY: 'Заприхождаване на доставка',
  CONFIRM_SEED_DELIVERY: 'Начална доставка на рампа',
  RAMP_SUBMIT_TO_OFFICE: 'Предаване на доставка от рампа към офис',
  SUBMIT_RAMP_DELIVERY: 'Предаване на доставка от рампа към офис',
  CREATE_INVOICE: 'Създаване на фактура',
  CREATE_INVOICE_3WAY_MATCH: 'Създаване на фактура (тройна сверка)',
  APPROVE_INVOICE: 'Одобрение на фактура',
  CONFIRM_PHYSICAL_ORIGINAL: 'Потвърден хартиен оригинал',
  ISSUE_MATERIAL: 'Изписване на материал към бригада',
  ISSUE_MULTILINE_PARTIAL_HARD_BLOCK: 'Частично изписване с блокиране по твърд лимит',
  ISSUE_MATERIAL_LOCKED_STAGE_SOFT: 'Превантивно изписване по заключен етап (>14д)',
  TRANSFER_MATERIAL: 'Вътрешен трансфер на материал',
  CONFIRM_TRANSFER: 'Потвърждаване на вътрешен трансфер',
  DISPATCH_TRANSFER_2STEP: 'Изпратен трансфер (Етап 1)',
  CONFIRM_TRANSFER_2STEP: 'Приет трансфер (Етап 2)',
  KSS_PLAN_AUTO_TRANSFERS: 'Автоматични вътрешни трансфери по КСС план',
  RETURN_BUFFER: 'Връщане в Свободен буфер',
  RETURN_SUPPLIER: 'Връщане към доставчик',
  SCRAP: 'Бракуване на материал',
  SCRAP_MATERIAL: 'Бракуване на материал',
  REQUEST_STORNO_2PERSON: 'Заявка за двойно сторно',
  STORNO_MOVEMENT: 'Сторниране на складова операция',
  APPROVE_STORNO_2PERSON: 'Одобрение на сторно (2-ро лице)',
  CREATE_SUBCONTRACTOR: 'Регистрация на подизпълнител',
  UPDATE_SUBCONTRACTOR: 'Актуализация на подизпълнител',
  CREATE_CONTRACT: 'Сключване на договор',
  CONVERT_OFFER_TO_CONTRACT: 'Преобразуване на оферта в рамков договор',
  ATTACH_CONTRACT_SCAN: 'Прикачване на скан към договор',
  CREATE_ACT19: 'Създаване на Акт 19',
  APPROVE_ACT19: 'Одобрение на Акт 19',
  RELEASE_ACT19_RETENTION: 'Освобождаване на гаранционна удръжка по Акт 19',
  PAY_ACT19: 'Плащане по Акт 19',
  RESERVE_STOCK: 'Складова резервация по заявка',
  RELEASE_RESERVATION: 'Освобождаване на складова резервация',
  CONFIRM_ORDER: 'Потвърждаване на чернова на поръчка',
  IMPORT_ACT19_EXCEL: 'Импорт на Акт 19 от Excel',
  CREATE_CLAIM: 'Съставяне на рекламация',
  CREATE_CLAIM_OR_DAMAGE: 'Съставяне на рекламация / щета',
  GENERATE_DELIVERY_CLAIMS: 'Автоматични рекламации по доставка',
  APPROVE_CLAIM: 'Одобрение на рекламация',
  RESOLVE_CLAIM_2_5: 'Уреждане на задържана рекламация',
  CREATE_MATERIAL: 'Нов артикул в каталога',
  UPDATE_MATERIAL_DETAILS: 'Корекция на артикул / речник',
  UPDATE_CATALOG: 'Актуализация на каталога',
  BACKFILL_AVIGEA_CATALOG: 'Авто-попълване на каталога за Сграда Авигея',
  CREATE_SUPPLIER: 'Нов доставчик',
  UPDATE_SUPPLIER: 'Актуализация на доставчик',
  CREATE_OFFER: 'Нова оферта',
  SELECT_OFFER: 'Избор на печеливша оферта',
  GENERATE_KSS_RFQ_BATCH: 'Генериране на запитвания за оферти по КСС',
  CREATE_CONCRETE_BATCH: 'Бетонова партида',
  RECORD_CONCRETE_SAMPLE: 'Резултат от бетонова проба',
  UPDATE_SCHEDULE_STAGE: 'Актуализация на етап от график',
  UPDATE_SCHEDULE_PROGRESS: 'Отчитане на напредък по линеен график',
  CREATE_VIP_CHANGE: 'VIP клиентска промяна',
  UPDATE_VIP_STATUS: 'Статус на VIP промяна',
  CREATE_REBAR_SCRAP: 'Баланс / скрап арматура',
  ABC_INVENTORY_COUNT: 'ABC инвентаризация',
  OKD_SITE_INSPECTION: 'ОКД ревизия на обект',
  UPDATE_INSPECTION_PRESCRIPTION: 'Обновяване на предписание от ревизия',
  UPDATE_GLOBAL_SETTINGS: 'Промяна на глобални настройки',
  UPDATE_SPEC_STATUS: 'Статус по Техническото задание',
  ARCHIVE_RECORD: 'Архивиране на запис',
  RESTORE_RECORD: 'Възстановяване на запис',
  ADD_DRAWING_REVISION: 'Нова ревизия на чертеж',
  UPDATE_KSS_LIMIT: 'Промяна на КСС лимит',
  ACK_ALL_NOTIFICATIONS: 'Отбелязване на известия като прочетени',
  RESOLVE_ALARM_10_1: 'Приключване на аларма',
  RECONCILE_BANK_PAYMENT: 'Банково разплащане по фактура',
  IMPORT_BANK_BATCH: 'Импорт на банков файл',
  IMPORT_BANK_BATCH_3_7: 'Импорт на банков файл',
  CONFIRM_BANK_ROW: 'Потвърждение на банков ред',
  CONFIRM_BANK_ROW_3_7: 'Потвърждение на банков ред',
  FLAG_BANK_ROW_OKD: 'Задържане на банков ред за ОКД',
  VERIFY_CAMERA_EVENT: 'Видео верификация от камера',
  ESCALATE_ANPR_ALARM: 'Ескалация на ANPR портална аларма',
  IMPORT_KSS_LIMITS: 'Импорт на КСС лимити',
  IMPORT_KSS_BASELINE_V1: 'Импорт на КСС (Базова версия 1)',
  IMPORT_RAW_KSS_MAPPED: 'Импорт на свързани КСС позиции',
  CREATE_KSS_REVISION: 'Нова ревизия на КСС',
  RESOLVE_KSS_MAPPING: 'Свързване на КСС позиция с каталога',
  AUTO_DISTRIBUTE_KSS_BY_RZP: 'Авто-разпределение на КСС по РЗП',
  UPDATE_KSS_LEVEL_DISTRIBUTION: 'Редакция на разбивка по нива',
  IMPORT_LINEAR_SCHEDULE: 'Импорт на линеен график',
  UNAPPROVED_PAYMENT_DETECTED: 'Критична аларма: Неодобрено банково плащане',
  OVERRIDE_MISMATCH_AND_APPROVE_INVOICE: 'Извънредно одобрение на фактура с разминаване',
  REJECT_INVOICE: 'Отхвърляне на фактура с отклонение',
  REJECT_CLAIM: 'Отхвърляне на рекламация',
  REJECT_ACT19: 'Отхвърляне на Протокол Акт 19',
  REJECT_VIP_CHANGE: 'Отхвърляне на VIP промяна',
  REJECT_STORNO: 'Отхвърляне на заявка за сторно',
  IMPORT_BULK_DATA: 'Масов импорт на данни',
  UPDATE_GPS_UNIT: 'Обновяване на GPS тракер',
  UPDATE_DOCUMENT: 'Корекция на документ',
  CREATE_USER: 'Регистрация на служител',
  UPDATE_USER_ACCESS: 'Промяна на права / чип на служител',
  LOG_RENTED_MACHINERY_7_3: 'Отчет на наета механизация',
  LOG_FUEL_WAYBILL_7_4: 'Отчет на гориво / пътен лист',
  RAMP_NO_DOC_ALARM_6_2: 'Аларма: разтоварване без документ',
  ANPR_PORTAL_ENTRY: 'ANPR портален вход',
  BOOK_INTERNAL_RENTAL: 'Начисляване на вътрешен наем на техника / кофраж',
  RECORD_LABOR_LOG: 'Сменен отчет за собствен труд на бригада',
  DEMO_DATA_RESET: 'Нулиране на тестовите данни',
  VITANIA_MACHINES_IMPORT: 'Импорт на машини за ревизия (Витания)',
  MACHINE_INVENTORY_START: 'Стартиране на инвентаризация на машини',
  MACHINE_INVENTORY_RECOUNT_START: 'Стартиране на доброяване (Кръг 2)',
  MACHINE_INVENTORY_COMPLETED: 'Финализиране на инвентаризация на машини',
  MACHINE_INVENTORY_RESET: 'Нулиране и започване отначало на ревизия',
  MACHINE_INVENTORY_ARCHIVE: 'Отказ / архивиране на ревизия на машини',
  OPENING_STOCK_IMPORT: 'Импорт на начални складови наличности',
};

export function fmtAuditActionBg(action?: string): string {
  const clean = (action || '').trim();
  if (!clean) return 'Системна операция';
  if (AUDIT_ACTION_BG_MAP[clean]) return AUDIT_ACTION_BG_MAP[clean];
  // Smart Bulgarian fallback if an unforeseen uppercase action code appears
  if (/^[A-Z0-9_]+$/.test(clean)) {
    if (clean.startsWith('CREATE_')) return 'Създаване на запис';
    if (clean.startsWith('UPDATE_')) return 'Промяна на запис';
    if (clean.startsWith('IMPORT_')) return 'Импорт на данни';
    if (clean.startsWith('APPROVE_')) return 'Одобрение на документ';
    if (clean.startsWith('CONFIRM_')) return 'Потвърждение на операция';
    if (clean.startsWith('RESOLVE_')) return 'Приключване на сигнал';
    if (clean.startsWith('ARCHIVE_')) return 'Архивиране на запис';
    if (clean.startsWith('GENERATE_')) return 'Автоматично генериране';
    return 'Системна операция';
  }
  return clean;
}

export function fmtAuditSummaryBg(summary?: string): string {
  if (!summary || !summary.trim()) return '—';
  let out = summary.trim();

  // Direct full-phrase / prefix replacements first
  out = out
    .replace(/\bphase1_operational\b/gi, 'фаза 1 (оперативна)')
    .replace(/\bphase2_original\b/gi, 'фаза 2 (оригинал)')
    .replace(/\bdemo_test cleared\b/gi, 'тестовите записи са изчистени')
    .replace(/\bclean seed epoch=/gi, 'чисти начални данни, цикъл: ')
    .replace(/\ball marked read\b/gi, 'всички маркирани като прочетени')
    .replace(/\bin_transit expected=/gi, 'в транзит очаквано: ')
    .replace(/\bin_transit lines=/gi, 'в транзит редове: ')
    .replace(/\bconfirmed lines=/gi, 'потвърдени редове: ')
    .replace(/\bExcel rows=/gi, 'редове от Excel: ')
    .replace(/\bsensor\/norm=/gi, 'сензор/норма: ')
    .replace(/\bwithout_order\b/gi, 'без поръчка')
    .replace(/\bUNAPPROVED_PAYMENT_DETECTED\b/g, 'засечено неодобрено плащане')
    .replace(/\bconfirmBankBatchRow\b/g, 'потвърждение на банков ред')
    .replace(/\bBLOCKED\b/g, 'БЛОКИРАНО')
    .replace(/\(isCurrent=true\)/gi, '(актуална ревизия)')
    .replace(/\bversion=v(\d+)\b/gi, 'Версия: $1');

  // Warehouse code assignments e.g. WH-CS=120, stock(WH-AV02)=1500m
  out = out.replace(/\bstock\(([^)]+)\)=/g, 'Наличност ($1): ');
  out = out.replace(/\b(WH-[A-Z0-9-]+)=/g, 'Склад $1: ');

  const keyMap: Array<[RegExp, string]> = [
    [/\bpaymentStatus=/g, 'Статус плащане: '],
    [/\bstornoStatus=/g, 'Сторно статус: '],
    [/\bmappingStatus=/g, 'Статус мапинг: '],
    [/\bstatus=/g, 'Статус: '],
    [/\bpayment=/g, 'Плащане: '],
    [/\bapproval=/g, 'Одобрение: '],
    [/\b3way=/g, 'Тройна сверка: '],
    [/\bbankAmount=/g, 'Банкова сума: '],
    [/\battemptedPaid=/g, 'Опит за плащане: '],
    [/\bnetPayable=/g, 'За плащане: '],
    [/\btotalEur=/g, 'Общо (€): '],
    [/\bcostEur=/g, 'Стойност (€): '],
    [/\bestEur=/g, 'Прогнозно (€): '],
    [/\bsavingsEur=/g, 'Икономия (€): '],
    [/\bscrapCost=/g, 'Стойност брак: '],
    [/\bcostDelta=/g, 'Промяна стойност: '],
    [/\bamt=/g, 'Сума: '],
    [/\bamount=/g, 'Сума: '],
    [/\bqtyReceived=/g, 'Прието к-во: '],
    [/\bqty=/g, 'К-во: '],
    [/\bsiteSpent=/g, 'Разход обект: '],
    [/\bsite=/g, 'Обект: '],
    [/\bwarehouse=/g, 'Склад: '],
    [/\bwh=/g, 'Склад: '],
    [/\bstock=/g, 'Наличност: '],
    [/\bspent=/g, 'Разход: '],
    [/\blinkedKss=/g, 'Свързани с КСС: '],
    [/\bkss=/g, 'КСС: '],
    [/\bbrigade=/g, 'Бригада: '],
    [/\bclaims=/g, 'Рекламации: '],
    [/\bclaim=/g, 'Рекламация: '],
    [/\bunitPrice=/g, 'Ед. цена: '],
    [/\bprice=/g, 'Цена: '],
    [/\bbudget=/g, 'Бюджет: '],
    [/\blimitMode=/g, 'Режим лимит: '],
    [/\blimit=/g, 'Лимит: '],
    [/\bsubMode=/g, 'Подрежим: '],
    [/\bmode=/g, 'Режим: '],
    [/\bwarn=/g, 'Праг предупрежд.: '],
    [/\bversion=/g, 'Версия: '],
    [/\bprevVersion=/g, 'Предходна версия: '],
    [/\bserviceSmr=/g, 'Труд/СМР: '],
    [/\bunmapped=/g, 'Несвързани: '],
    [/\bmapped=/g, 'Свързани: '],
    [/\baddedSites=/g, 'Добавени обекти: '],
    [/\baddedMaterials=/g, 'Добавени артикули: '],
    [/\baddedMappings=/g, 'Добавени правила: '],
    [/\baddedStages=/g, 'Добавени етапи: '],
    [/\baddedInv=/g, 'Добавени наличности: '],
    [/\bstages=/g, 'Етапи: '],
    [/\bunlocked=/g, 'Отключени: '],
    [/\bupcoming14d=/g, 'Предстоящи (14д): '],
    [/\blocked=/g, 'Заключени: '],
    [/\bradarAlerts=/g, 'Аларми радар: '],
    [/\bcontrolDate=/g, 'Контролна дата: '],
    [/\bprogress=/g, 'Изпълнение: '],
    [/\bS\/N=/g, 'Сер. №: '],
    [/\bQR=/g, 'QR код: '],
    [/\blocation=/g, 'Локация: '],
    [/\bloc=/g, 'Локация: '],
    [/\bowner=/g, 'Отговорник: '],
    [/\bmanager=/g, 'Управител: '],
    [/\bbuyer=/g, 'Баер: '],
    [/\bhours=/g, 'Моточасове: '],
    [/\bwarrantyUntil=/g, 'Гаранция до: '],
    [/\bcost=/g, 'Стойност: '],
    [/\btotalRepairPct=/g, 'Ремонти %: '],
    [/\brequests=/g, 'Заявки: '],
    [/\btotal=/g, 'Общо: '],
    [/\bitems=/g, 'Позиции: '],
    [/\blines=/g, 'Редове: '],
    [/\bmovements=/g, 'Движения: '],
    [/\btwoStep=/g, 'Двуетапно: '],
    [/\bexpected=/g, 'Очаквано: '],
    [/\bconfirmed=/g, 'Потвърдено: '],
    [/\btoAfter=/g, 'След трансфер: '],
    [/\bfrom=/g, 'От: '],
    [/\bpendingDelta=/g, 'Чакаща промяна: '],
    [/\borigDelta=/g, 'Първична промяна: '],
    [/\bstornoDelta=/g, 'Сторно корекция: '],
    [/\brequestedBy=/g, 'Заявено от: '],
    [/\bapprovedBy=/g, 'Одобрено от: '],
    [/\bresolvedBy=/g, 'Приключено от: '],
    [/\bEIK=/g, 'ЕИК: '],
    [/\bIBAN=/g, 'Банкова сметка: '],
    [/\bphone=/g, 'Тел.: '],
    [/\bspecialty=/g, 'Специалност: '],
    [/\bvalue=/g, 'Стойност: '],
    [/\bretention=/g, 'Гаранция: '],
    [/\bcontractRemaining=/g, 'Остатък по договор: '],
    [/\bgross=/g, 'Бруто: '],
    [/\bnet=/g, 'Нето: '],
    [/\bholdPayment=/g, 'Задържано плащане: '],
    [/\bheldForOkd=/g, 'Задържано за ОКД: '],
    [/\brequiresManualReview=/g, 'Ръчна проверка: '],
    [/\binvoiceRemainsUnpaid=/g, 'Остава неплатена: '],
    [/\bhasDocument=/g, 'С документ: '],
    [/\bhasOpenTabletDoc=/g, 'Отворен таблетен док.: '],
    [/\btype=/g, 'Вид: '],
    [/\bdoc=/g, 'Док.: '],
    [/\bkind=/g, 'Вид: '],
    [/\bcode=/g, 'Код: '],
    [/\bsku=/g, 'Код артикул: '],
    [/\bfactor=/g, 'Коефициент: '],
    [/\bsavedRule=/g, 'Запазено правило: '],
    [/\bconv=/g, 'Конверсия: '],
    [/\bmappings=/g, 'Съответствия: '],
    [/\bterms=/g, 'Срок плащане: '],
    [/\bforecast=/g, 'Прогноза: '],
    [/\bunlock=/g, 'Отключване: '],
    [/\bdelay=/g, 'Закъснение: '],
    [/\bblockedStd=/g, 'Блокиран стд. артикул: '],
    [/\bblockedCount=/g, 'Блокирани бр.: '],
    [/\bblocked=/g, 'Блокирани: '],
    [/\bvalid=/g, 'Валидни: '],
    [/\bsuggestions=/g, 'Предложения: '],
    [/\bscrap=/g, 'Скрап: '],
    [/\bticket=/g, 'Кантарна бележка: '],
    [/\bscore=/g, 'Резултат: '],
    [/\brisk=/g, 'Риск: '],
    [/\bfindings=/g, 'Констатации: '],
    [/\barchived=/g, 'Архивиран: '],
    [/\bdeactivatedOld=/g, 'Деактивирани стари: '],
    [/\bunread=/g, 'Непрочетени: '],
    [/\bresolved=/g, 'Приключен: '],
    [/\bseverity=/g, 'Критичност: '],
    [/\bcomment=/g, 'Коментар: '],
    [/\bnote=/g, 'Бележка: '],
    [/\bbankBatchRef=/g, 'Банков пакет: '],
    [/\bpaid=/g, 'Платено: '],
    [/\brows=/g, 'Редове: '],
    [/\baccuracy=/g, 'Точност: '],
    [/\balarms=/g, 'Аларми: '],
    [/\balarm=/g, 'Аларма: '],
    [/\binvoices=/g, 'Фактури: '],
    [/\bdelivery=/g, 'Доставка: '],
    [/\border=/g, 'Поръчка: '],
    [/\bimported=/g, 'Импортирани: '],
    [/\bskipped=/g, 'Пропуснати: '],
    [/\bevents=/g, 'Събития: '],
    [/\balert=/g, 'Сигнал: '],
    [/\brole=/g, 'Роля: '],
    [/\bchip=/g, 'Чип: '],
    [/\bdeputy=/g, 'Заместник: '],
    [/\bactive=/g, 'Активен: '],
    [/\bPTO=/g, 'ПТО: '],
    [/\bPump=/g, 'Помпа: '],
    [/\bTR=/g, 'ТР: '],
    [/\bSK=/g, 'Домакин: '],
    [/\brzpPct=/g, 'РЗП %: '],
    [/\bzud=/g, 'ЗУТ: '],
    [/\breported=/g, 'Отчетено: '],
    [/\bdiscrepancy=/g, 'Разлика: '],
    [/\binput=/g, 'Входни редове: '],
    [/\bsum=/g, 'Сума нива: '],
    [/\blevels=/g, 'Нива: '],
    [/\bcreated=/g, 'Създадени: '],
    [/\bphotos=/g, 'Снимки: '],
    [/\bdamage=/g, 'Повреда: '],
    [/\bscan=/g, 'Скан: '],
    [/\bisCurrent=/g, 'Актуална: '],
    [/\bEUR\/t\b/g, '€/т'],
    [/\bEUR\b/g, '€'],
    [/\s+vs\s+/g, ' срещу '],
  ];
  for (const [re, rep] of keyMap) {
    out = out.replace(re, rep);
  }

  // Catch any unforeseen English camelCase/identifier key= so 0 raw englishKey= remain
  out = out.replace(/\b([a-zA-Z][a-zA-Z0-9_]*)=/g, 'Параметър: ');

  const valMap: Record<string, string> = {
    matched: 'съвпада',
    matched_auto: 'автоматично съвпадение',
    mismatch_hold: 'задържана (разлика)',
    mismatch: 'разминаване',
    pending_review: 'чака преглед',
    pending_office: 'чака офис',
    pending_approval: 'чака 2-ро одобрение',
    pending: 'чака обработка',
    draft_ramp: 'чернова на рампа',
    draft: 'чернова',
    confirmed: 'потвърдена',
    approved: 'одобрена',
    urgent_approved: 'спешна за плащане',
    unapproved: 'неодобрена',
    urgent: 'спешна',
    blocked_claim: 'блокирана (рекламация)',
    claim_hold: 'задържана с рекламация',
    paid_bank: 'платена по банка',
    partially_paid: 'частично платена',
    paid: 'платена',
    resolved: 'приключена',
    open: 'отворена',
    closed: 'затворена',
    none: 'няма',
    manual: 'ръчно',
    soft: 'мек контрол',
    hard: 'твърд лимит',
    live: 'реален режим',
    demo: 'демо режим',
    true: 'да',
    false: 'не',
    critical: 'критична',
    high: 'висока',
    medium: 'средна',
    low: 'ниска',
    red: 'критична',
    amber: 'предупреждение',
    blue: 'информация',
    internal_transfer: 'вътрешен трансфер',
    return_buffer: 'връщане в буфер',
    return_supplier: 'връщане на доставчик',
    supplier_framework: 'рамков договор',
    subcontractor_act19: 'договор подизпълнител',
    vip_annex: 'VIP анекс',
    material: 'материал',
    service_smr: 'труд/СМР',
    mapped: 'свързана',
    unmapped: 'несвързана',
    replacement: 'замяна',
    credit_note: 'кредитно известие',
    deduction: 'удръжка',
    initial: 'първоначално',
    updated: 'обновено',
    okd: 'ОКД',
    ceo: 'Изп. директор',
    cs: 'Централен склад',
    buyer: 'Баер',
    site_manager: 'Техн. ръководител',
    storekeeper: 'Домакин',
    operator: 'Оператор Фактури',
    inspector: 'Инспектор',
    PASS: 'ИЗДЪРЖАНА',
    RISK: 'РИСК',
  };

  out = out.replace(
    /(: )([a-z_]+|PASS|RISK|n\/a)\b/g,
    (full, prefix: string, token: string) => {
      if (token === 'n/a') return `${prefix}няма`;
      return valMap[token] ? `${prefix}${valMap[token]}` : full;
    }
  );
  // Standalone trailing tokens e.g. ", updated" or "initial"
  out = out
    .replace(/\bn\/a\b/gi, 'няма')
    .replace(/,\s*updated\b/gi, ', обновено')
    .replace(/^none$/i, 'няма')
    .replace(/^initial$/i, 'първоначално')
    .replace(/\b(\d+)d\b/g, '$1 дни')
    .replace(/\b(\d+(?:\.\d+)?)m3\b/g, '$1 м³')
    .replace(/\b(\d+(?:\.\d+)?)t\b/g, '$1 т')
    .replace(/\b(\d+(?:\.\d+)?)m\b/g, '$1 м');

  return out;
}

const AUDIT_ENTITY_TYPE_BG_MAP: Record<string, string> = {
  site: 'Строителен обект',
  warehouse: 'Склад',
  material: 'Номенклатурен артикул',
  supplier: 'Доставчик',
  subcontractor: 'Подизпълнител',
  brigade: 'Бригада',
  user: 'Служител',
  request: 'Заявка за материали',
  order: 'Поръчка за доставка',
  offer: 'Търговска оферта',
  contract: 'Договор',
  delivery: 'Складова доставка',
  invoice: 'Фактура',
  movement: 'Складово движение',
  transfer: 'Вътрешен трансфер',
  claim: 'Рекламация / Брак',
  kss: 'КСС лимит',
  act19: 'Протокол Акт 19',
  schedule: 'Линеен график',
  asset: 'ДМА / Машина',
  concrete: 'Бетонов възел',
  rebar: 'Арматура и скрап',
  vip: 'VIP промяна',
  camera: 'Камера / Портал',
  gps: 'Автопарк и GPS',
  inspection: 'Ревизия ОКД',
  bank: 'Банков пакет',
  alarm: 'Системна аларма',
  settings: 'Системни настройки',
  spec: 'Техническо задание',
  drawing: 'Чертеж',
  labor: 'Собствен труд / Бригада',
  equipment_rental: 'Вътрешен наем техника',
};

export interface FormattedAuditEntryBg {
  actionBg: string;
  entityTypeBg: string;
  beforeBg: string;
  afterBg: string;
  changeBg: string;
}

export function formatAuditEntryBg(
  entry: Pick<ErpAuditLogEntry, 'action'> &
    Partial<Pick<ErpAuditLogEntry, 'beforeSummary' | 'afterSummary' | 'entityType' | 'entityLabel'>>
): FormattedAuditEntryBg {
  const actionBg = fmtAuditActionBg(entry.action);
  const rawEntity = (entry.entityType || '').trim();
  const entityTypeBg =
    AUDIT_ENTITY_TYPE_BG_MAP[rawEntity] ||
    (rawEntity && !/^[a-z_]+$/i.test(rawEntity) ? rawEntity : 'Документ / Запис');
  const beforeBg = fmtAuditSummaryBg(entry.beforeSummary);
  const afterBg = fmtAuditSummaryBg(entry.afterSummary);
  const changeBg =
    beforeBg && beforeBg !== '—' && beforeBg !== afterBg ? `${beforeBg} → ${afterBg}` : afterBg;
  return {
    actionBg,
    entityTypeBg,
    beforeBg,
    afterBg,
    changeBg,
  };
}
